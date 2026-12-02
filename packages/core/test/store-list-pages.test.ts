import { expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { int } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { StoreOwnerTables } from "../src/store/adapter.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { inArray, listedValues, type WhereNode } from "../src/store/expression.ts";
import { query } from "../src/store/query.ts";
import { openStore } from "../src/store/store.ts";
import { defineTable } from "../src/store/table.ts";
import { rowsPage, TableHandle } from "../src/store/table-handle.ts";

it("counts nested list values without treating scalar filters as list bindings", () => {
	const condition: WhereNode = {
		and: [
			{ inArray: ["bucket", Array.from({ length: 151 }, (_, index) => index)] },
			{
				or: [
					{ not: { inArray: ["item", [0, 1, 2]] } },
					{ exists: ["other", [["bucket", "bucket"]], { inArray: ["bucket", [4, 5]] }] },
					{ exists: ["other", [["bucket", "bucket"]], null] },
					{ prefix: ["name", "folder/"] },
				],
			},
			{ eq: ["item", 0] },
			{ and: [] },
			{ or: [] },
		],
	};
	expect(listedValues(condition)).toBe(156);
	expect(rowsPage({ condition })).toBe(156);
	expect(rowsPage({ condition: undefined })).toBe(100);
	expect(rowsPage({ condition: { inArray: ["bucket", []] } })).toBe(100);
	expect(rowsPage({ condition: { inArray: ["bucket", [2, 3]] } })).toBe(100);
	const terms = Array<WhereNode>(2);
	terms[1] = { inArray: ["bucket", [2, 3]] };
	expect(listedValues({ and: terms })).toBe(2);
	expect(listedValues({ or: terms })).toBe(2);
});

it("bounds repeated key-list bindings while streaming complete composite-key rows", async () => {
	const database = await openNodeSqliteDatabase(":memory:");
	const store = await openStore(sqliteBackend(database), context);
	const owned = new StoreOwnerTables(store, "list-pages", { label: "list-pages" });
	const definition = defineTable("items", {
		version: 1,
		columns: { bucket: int(), item: int() },
		key: ["bucket", "item"],
	});
	const table = owned.declare(definition);
	const handle = new TableHandle(definition, table.sql.table, store, {
		label: "list-pages",
		scope: {},
		assertLive() {},
		fail(error) {
			throw error;
		},
	});
	try {
		await owned.prepare(context);
		const expected = Array.from({ length: 768 }, (_, index) => ({ bucket: Math.floor(index / 3), item: index % 3 }));
		await store.commit(
			[
				{
					order: "write",
					async apply(step) {
						const writes = [];
						for (const row of expected.toReversed()) writes.push(await table.put(step, table.encode(row)));
						return writes;
					},
				},
			],
			{ admit: () => true, adopt() {} },
			context,
		);
		const keys = Array.from({ length: 270 }, (_, index) => index);
		const encoded = JSON.stringify(keys);
		const select = query(definition).where((row) => inArray(row.bucket, keys));
		const requests = vi.spyOn(database, "all");
		const actual = [];
		for await (const row of handle.rows(select, context)) actual.push(row);
		expect(actual).toEqual(expected);
		// Count values actually sent in the list binding, rather than elapsed time or SQL statement preparations.
		const bound = requests.mock.calls.reduce(
			(total, [sql, ...values]) =>
				total + (sql.includes("json_each(?)") ? values.filter((value) => value === encoded).length * keys.length : 0),
			0,
		);
		expect(bound).toBeGreaterThan(0);
		expect(bound).toBeLessThanOrEqual(keys.length + expected.length);
		const first = await handle.page(select, 7, context);
		expect(first.items).toEqual(expected.slice(0, 7));
		expect(first.next).toBeDefined();
		requests.mockRestore();
	} finally {
		await store.close(context);
	}
});
