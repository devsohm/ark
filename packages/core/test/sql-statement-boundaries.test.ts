import { expect, test } from "vitest";
import type { SqliteValue } from "../src/sqlite/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { whereSql, columnSql, TableSql, createTableSql } from "../src/store/sql.ts";

test("an exists SQL condition needs a bound read renderer", () => {
	expect(() => whereSql({ exists: ["groups", [], null] }, [])).toThrow("exists is rendered by a read");
});

test("text SQL columns preserve their declared storage type", () => {
	expect(columnSql("label", { type: "str" })).toEqual(['"label" TEXT NOT NULL']);
});

test("compiled membership filters compare the same text that SQLite stores", async () => {
	const db = await openNodeSqliteDatabase(":memory:");
	try {
		await db.exec("CREATE TABLE membership_values (value ANY NOT NULL) STRICT");
		for (const value of ["\uD800", "\uDFFF", "a\uD800b", "😀", "plain", true, false, 3]) {
			const stored =
				typeof value === "string" ? value.toWellFormed() : typeof value === "boolean" ? Number(value) : value;
			await db.run("DELETE FROM membership_values");
			await db.run("INSERT INTO membership_values VALUES (?)", stored);
			const params: SqliteValue[] = [];
			const condition = whereSql({ inArray: ["value", [value]] }, params);
			expect(await db.all(`SELECT value FROM membership_values WHERE ${condition}`, ...params)).toEqual([
				{ value: stored },
			]);
		}
	} finally {
		await db.close();
	}
});

test("numeric SQL columns use SQLite REAL storage without integer constraints", async () => {
	expect(columnSql("score", { type: "num" })).toEqual(['"score" REAL NOT NULL']);
	const db = await openNodeSqliteDatabase(":memory:");
	try {
		await db.exec(createTableSql("scores", { id: { type: "str" }, score: { type: "num" } }, ["id"]));
		await db.run('INSERT INTO "scores" ("id", "score", "$v") VALUES (?, ?, ?)', "one", 1.25, 1);
		expect(await db.get('SELECT "score" FROM "scores"')).toEqual({ score: 1.25 });
	} finally {
		await db.close();
	}
});

test.each(["asc", "desc"] as const)("SQL continuation keeps composite order in %s direction", async (direction) => {
	const db = await openNodeSqliteDatabase(":memory:");
	try {
		await db.run(createTableSql("ordered", { group: { type: "str" }, id: { type: "int" } }, ["group", "id"]));
		const sql = new TableSql(
			"ordered",
			[
				{ name: "group", type: "str" },
				{ name: "id", type: "int" },
			],
			["group", "id", "$v"],
			["group", "id"],
		);
		for (const [group, id] of [
			["a", 1],
			["a", 2],
			["b", 1],
		] as const)
			await db.run(sql.put, group, id, 1);
		const statement = sql.select(undefined, { columns: ["group", "id"], direction }, ["a", 2], 10);
		expect(await db.all(statement.sql, ...statement.params)).toEqual(
			direction === "asc" ? [{ group: "b", id: 1 }] : [{ group: "a", id: 1 }],
		);
	} finally {
		await db.close();
	}
});
