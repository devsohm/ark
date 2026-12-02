import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { int, obj, opt, str } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { defineTable, evolveTable, json, openStore, sqliteBackend } from "../src/store/index.ts";
import { Condition } from "../src/store/expression.ts";
import { ObjectsStore } from "../src/store/store.ts";
import { TableChanges } from "../src/store/table-changes.ts";
import { TableHandle } from "../src/store/table-handle.ts";
import { prepareTables } from "../src/store/table-migration.ts";
import type { StagedWrite } from "../src/store/step.ts";

const definition = defineTable("entries", {
	version: 1,
	columns: { id: str(), meta: opt(json(obj({ count: int() }), { version: 2 })) },
	key: ["id"],
});

const fence = { admit: () => true, adopt() {} };

const owner = {
	label: "json-lifecycle",
	scope: {},
	assertLive() {},
	fail(error: Error) {
		throw error;
	},
};

const name = "json-lifecycle:entries";

const selectA = new Condition("eq", [definition.refs.id, "a"]);

async function fixture() {
	const database = await openNodeSqliteDatabase(":memory:");
	const store = await openStore(sqliteBackend(database), context);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the SQLite Store");
	try {
		await prepareTables([{ table: name, definition }], store, fence, owner.label, context);
		const handle = new TableHandle(definition, name, store, owner);
		const write = async (edit: (change: TableChanges) => void) => {
			const writes: StagedWrite[] = [];
			edit(new TableChanges(handle, writes));
			await store.commit(writes, fence, context);
		};
		await write((change) => {
			change.put({ id: "a", meta: { count: 1 } });
			change.put({ id: "b" });
		});
		return {
			database,
			store,
			handle,
			write,
			async [Symbol.asyncDispose]() {
				await store.close(context);
			},
		};
	} catch (error) {
		await store.close(context);
		throw error;
	}
}

test.each(["keyed", "bulk"] as const)(
	"%s JSON updates retain the cell version and clear it when the optional value is removed",
	async (mode) => {
		await using app = await fixture();
		await app.write((change) => {
			if (mode === "keyed") change.update({ id: "a" }, { meta: { count: 7 } });
			else change.updateWhere(selectA, { meta: { count: 7 } });
		});
		expect(await app.handle.get({ id: "a" }, context)).toEqual({ id: "a", meta: { count: 7 } });
		expect(await app.database.get(`SELECT meta, "meta$v" FROM "${name}" WHERE id = ?`, "a")).toEqual({
			meta: '{"count":7}',
			meta$v: 2,
		});
		await app.write((change) => {
			if (mode === "keyed") change.update({ id: "a" }, { meta: null });
			else change.updateWhere(selectA, { meta: null });
		});
		expect(await app.handle.get({ id: "a" }, context)).toEqual({ id: "a", meta: null });
		expect(await app.database.get(`SELECT meta, "meta$v" FROM "${name}" WHERE id = ?`, "a")).toEqual({
			meta: "null",
			meta$v: 2,
		});
		await app.write((change) => {
			if (mode === "keyed") change.update({ id: "a" }, { meta: undefined });
			else change.updateWhere(selectA, { meta: undefined });
		});
		expect(await app.handle.get({ id: "a" }, context)).toEqual({ id: "a" });
		expect(await app.database.get(`SELECT meta, "meta$v" FROM "${name}" WHERE id = ?`, "a")).toEqual({
			meta: null,
			meta$v: null,
		});
		expect(await app.handle.get({ id: "b" }, context)).toEqual({ id: "b" });
	},
);

test("renaming and dropping a JSON column migrate its version column without losing other row data", async () => {
	await using app = await fixture();
	const renamed = evolveTable(definition, (table) => table.rename("meta", "payload"));
	await prepareTables([{ table: name, definition: renamed }], app.store, fence, owner.label, context);
	const current = new TableHandle(renamed, name, app.store, owner);
	expect(await current.get({ id: "a" }, context)).toEqual({ id: "a", payload: { count: 1 } });
	expect(await current.get({ id: "b" }, context)).toEqual({ id: "b" });
	expect(await app.database.get(`SELECT payload, "payload$v" FROM "${name}" WHERE id = ?`, "a")).toEqual({
		payload: '{"count":1}',
		payload$v: 2,
	});
	const dropped = evolveTable(renamed, (table) => table.drop("payload"));
	await prepareTables([{ table: name, definition: dropped }], app.store, fence, owner.label, context);
	const final = new TableHandle(dropped, name, app.store, owner);
	expect(await final.get({ id: "a" }, context)).toEqual({ id: "a" });
	expect(await final.get({ id: "b" }, context)).toEqual({ id: "b" });
	const columns = await app.database.all<{ name: string }>(`PRAGMA table_info("${name}")`);
	expect(columns.map((row) => row.name).sort()).toEqual(["$v", "id"]);
});

test("count statements bind filter values and return correct totals from the saved table", async () => {
	await using app = await fixture();
	for (const [where, expected] of [
		[undefined, 2],
		[{ eq: ["id", "a"] }, 1],
		[{ eq: ["id", "a' OR 1=1 --"] }, 0],
	] as const) {
		const statement = app.handle.sql.count(where);
		expect(await app.database.get(statement.sql, ...statement.params)).toEqual({ count: expected });
	}
	expect(await app.handle.get({ id: "a" }, context)).toEqual({ id: "a", meta: { count: 1 } });
});
