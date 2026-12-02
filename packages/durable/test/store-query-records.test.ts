import { defineTable, int, json, OwnerTable, str } from "@ark/core/store";
import { obj } from "@ark/core/contracts";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { expect, test } from "vitest";
import { TableQueries } from "../src/storage/store/queries.ts";

test("record queries decode mixed JSON versions in key order and leave stored rows unchanged", async () => {
	const table = new OwnerTable(
		defineTable("query-records", {
			version: 1,
			columns: {
				id: int(),
				record: json(obj({ label: str() }), {
					version: 2,
					migrate(value, from) {
						if (from !== 1 || typeof value !== "string") throw new Error("Unsupported record version");
						return { label: value };
					},
				}),
			},
			key: ["id"],
		}),
		"query-records",
	);
	const queries = new TableQueries(table),
		database = await openNodeSqliteDatabase(":memory:");
	try {
		await database.exec('CREATE TABLE "query-records" (id INTEGER PRIMARY KEY, record TEXT, "record$v" INTEGER)');
		await database.run('INSERT INTO "query-records" VALUES (?, ?, ?)', 1, '"legacy"', 1);
		await database.run('INSERT INTO "query-records" VALUES (?, ?, ?)', 2, '{"label":"current"}', 2);
		const first = await queries.byId(database, 1);
		if (!first) throw new Error("Expected the stored legacy record");
		expect(queries.record(first, context)).toEqual({ label: "legacy" });
		expect(first).toEqual({ record: '"legacy"', record$v: 1 });
		const rows = await queries.select(database, [], "ascending", 10),
			values: unknown[] = [];
		queries.records(rows, values, context);
		expect(values).toEqual([{ label: "legacy" }, { label: "current" }]);
		const newest = await queries.first(database, [["id", "gte", 1]], "descending");
		if (!newest) throw new Error("Expected the most recent record");
		expect(queries.record(newest, context)).toEqual({ label: "current" });
		expect(await queries.byId(database, 999)).toBeUndefined();
		expect(await queries.first(database, [["id", "eq", 999]], "ascending")).toBeUndefined();
		expect(await queries.select(database, [], "descending", 1)).toEqual([
			{ record: '{"label":"current"}', record$v: 2 },
		]);
		expect(await database.all('SELECT * FROM "query-records" ORDER BY id')).toEqual([
			{ id: 1, record: '"legacy"', record$v: 1 },
			{ id: 2, record: '{"label":"current"}', record$v: 2 },
		]);
	} finally {
		await database.close();
	}
});
