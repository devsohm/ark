import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT } from "../src/context/index.ts";
import { int, opt, str } from "../src/contracts/index.ts";
import { defineColumns } from "../src/store/index.ts";
import { applySet, matches } from "../src/store/evaluate.ts";
import { ColumnRef, add, coalesce, compileSet, prefix } from "../src/store/expression.ts";
import { decodeCursor, encodeCursor, query } from "../src/store/query.ts";
import { createTableSql, TableSql } from "../src/store/sql.ts";
import { defineTable } from "../src/store/table.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import type { SqliteValue } from "../src/sqlite/index.ts";

it("binds user text, updates nullable counters, and agrees with the SQL evaluator", async () => {
	const table = defineTable("items", {
		version: 1,
		columns: { id: str(), text: str(), count: opt(int()) },
		key: ["id"],
	});
	const rows = [
		{ id: "a", text: "note/'😀", count: 3 },
		{ id: "b", text: "other" },
	];
	const db = await openNodeSqliteDatabase(":memory:");
	try {
		await db.run(createTableSql("items", table.record, table.key));
		const sql = new TableSql("items", table.columns, table.rows.physical, table.key);
		for (const row of rows) await db.run(sql.put, ...table.rows.put(row, 1).params);
		const selected = query(table).where((row) => prefix(row.text, "note/"));
		const read = sql.select(selected.condition, selected.order, undefined, 20);
		expect(read.params).toEqual(["note/", "note0", 20]);
		expect(await db.all(read.sql, ...read.params)).toEqual([{ id: "a", text: "note/'😀", count: 3 }]);
		expect(rows.filter((row) => matches(selected.condition!, row)).map((row) => row.id)).toEqual(["a"]);
		const set = compileSet(table, { count: add(coalesce(new ColumnRef<number, "int">("count"), 0), 2) }, "update");
		const update = sql.updateWhere({ and: [] }, set, new Map());
		await db.run(update.sql, ...update.params);
		const values = await db.all<Record<string, SqliteValue>>("SELECT * FROM items ORDER BY id");
		expect(values.map((row) => table.rows.decode(row, BACKGROUND_CONTEXT))).toEqual(
			rows.map((row) => applySet(set, row, "items")),
		);
	} finally {
		await db.close();
	}
});

it("keeps queries immutable and binds page cursors to their table and ordering", () => {
	const table = defineTable("entries", {
		version: 1,
		columns: { id: str(), time: int() },
		key: ["id"],
	});
	const base = query(table),
		sorted = base.orderBy((row) => row.time, "desc");
	expect(base.order).toEqual({ columns: ["id"], direction: "asc" });
	expect(sorted.order).toEqual({ columns: ["time", "id"], direction: "desc" });
	const cursor = encodeCursor("owner:entries", sorted.order, [4, "a"]);
	expect(decodeCursor(table, "owner:entries", sorted.order, cursor)).toEqual([4, "a"]);
	expect(() => decodeCursor(table, "other:entries", sorted.order, cursor)).toThrow("not one of this table's order");
});

it("cursor decoding rejects nonstring input and encoded JSON primitives without affecting a valid cursor", () => {
	const table = defineTable("cursor-input", { version: 1, columns: { id: str() }, key: ["id"] });
	const order = query(table).order;
	const invalid: unknown[] = [undefined, null, 0, false, {}, []];
	for (const value of [null, false, 3, "text"]) invalid.push(btoa(JSON.stringify(value)));
	for (const value of invalid)
		expect(() => decodeCursor(table, "owner:cursor-input", order, value)).toThrow(
			expect.objectContaining({ code: "invalid", reason: "args" }),
		);
	const cursor = encodeCursor("owner:cursor-input", order, ["retained"]);
	expect(decodeCursor(table, "owner:cursor-input", order, cursor)).toEqual(["retained"]);
});

it("a JavaScript query callback that returns no column fails without changing the original query", () => {
	const table = defineTable("callback-input", { version: 1, columns: { id: str() }, key: ["id"] });
	const set = defineColumns("callback-matches", { columns: { id: str() }, key: ["id"] });
	const read = query(table);
	for (const value of [undefined, null])
		expect(() => Reflect.apply(read.join, read, [set, () => value])).toThrow(
			expect.objectContaining({ code: "invalid", reason: "args" }),
		);
	expect(() => Reflect.apply(read.orderBy, read, [() => undefined])).toThrow(
		expect.objectContaining({ code: "invalid", reason: "args" }),
	);
	expect(read.order).toEqual({ columns: ["id"], direction: "asc" });
	expect(read.join(set, (row) => ({ id: row.id })).joined?.pairs).toEqual([["id", "id"]]);
});
