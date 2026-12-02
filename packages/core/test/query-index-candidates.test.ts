import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { int } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { IdAllocator } from "../src/store/allocator.ts";
import { and, eq, inArray } from "../src/store/expression.ts";
import { query, type Query } from "../src/store/query.ts";
import { Read } from "../src/store/read.ts";
import { ReadIndex } from "../src/store/read-index.ts";
import { ReadPlan } from "../src/store/read-plan.ts";
import { ReadRefresh, Reads } from "../src/store/reads.ts";
import type { SqliteValue } from "../src/sqlite/index.ts";
import type { KeyedChange } from "../src/store/skip.ts";
import { Step } from "../src/store/step.ts";
import { defineTable } from "../src/store/table.ts";

const rows = defineTable("items", { version: 1, columns: { id: int(), a: int(), b: int(), c: int() }, key: ["id"] });
const read = (value: Query) =>
	new Read(
		new ReadPlan(value, "items", {}, "rows", new Reads()),
		{ kind: "rows", range: { limit: 10 } },
		{ adopt() {} },
	);

it("keeps unbounded equality combinations available through the ordinary refresh path", async () => {
	const database = await openNodeSqliteDatabase(":memory:");
	try {
		const index = new ReadIndex();
		const step = new Step(database, 1, new IdAllocator(2), new Map());
		const wide = read(
			query(rows).where((row) =>
				inArray(
					row.a,
					Array.from({ length: 33 }, (_, n) => n),
				),
			),
		);
		const empty = read(query(rows).where((row) => inArray(row.a, [])));
		for (const value of [wide, empty]) index.add(value);
		index.kept(wide);
		expect(await index.candidates("absent", [], step, new Map())).toEqual(new Set());
		expect(await index.candidates("items", [], step, new Map())).toEqual(new Set([wide, empty]));
		expect(step.statements).toBe(0);
		index.delete(wide);
		index.delete(empty);
		expect(await index.candidates("items", [], step, new Map())).toEqual(new Set());
	} finally {
		await database.close();
	}
});

it("sorts equality columns consistently and looks up a changed row once per candidate pass", async () => {
	const database = await openNodeSqliteDatabase(":memory:");
	try {
		await database.exec(
			"CREATE TABLE items (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER, c INTEGER); INSERT INTO items VALUES (1, 1, 2, 3)",
		);
		const index = new ReadIndex();
		const watched = read(query(rows).where((row) => and(eq(row.c, 3), eq(row.a, 1), eq(row.b, 2))));
		index.add(watched);
		watched.know([]);
		const step = new Step(database, 1, new IdAllocator(2), new Map());
		const changes: KeyedChange[] = [
			{ table: "items", kind: "put", key: { id: 1 }, assigned: undefined },
			{ table: "items", kind: "update", key: { id: 1 }, assigned: ["a"] },
			{ table: "items", kind: "update", key: { id: 99 }, assigned: ["a"] },
		];
		const selected = new Map<Read, KeyedChange[]>();
		expect(await index.candidates("items", changes, step, selected)).toEqual(new Set());
		expect(selected.get(watched)).toEqual(changes.slice(0, 2));
		expect(step.statements).toBe(2);
		index.delete(watched);
	} finally {
		await database.close();
	}
});

it("tolerates a reader closing while another table's candidate lookup is in flight", async () => {
	const database = await openNodeSqliteDatabase(":memory:");
	try {
		await database.exec(
			"CREATE TABLE items (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER, c INTEGER); INSERT INTO items VALUES (1, 1, 2, 3)",
		);
		const reads = new Reads();
		const first = read(query(rows).where((row) => eq(row.a, 1)));
		const closing = new Read(
			new ReadPlan(query(rows), "other", {}, "rows", reads),
			{ kind: "rows", range: { limit: 10 } },
			{ adopt() {} },
		);
		reads.add(first);
		reads.add(closing);
		first.know([]);
		const get = database.get.bind(database);
		let closed = false;
		database.get = async <T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> => {
			const pending = get<T>(sql, ...params);
			if (!closed) {
				closed = true;
				reads.delete(closing);
			}
			return pending;
		};
		const refresh = new ReadRefresh(
			reads,
			["items", "other"],
			() => [
				{ table: "items", kind: "put", key: { id: 1 }, assigned: undefined },
				{ table: "other", kind: "bulk", assigned: undefined },
			],
			context,
		);
		await expect(refresh.write.apply(new Step(database, 1, new IdAllocator(2), new Map()))).resolves.toEqual([]);
		expect(closed).toBe(true);
		expect(reads.on("other")).toBeUndefined();
		reads.delete(first);
	} finally {
		await database.close();
	}
});
