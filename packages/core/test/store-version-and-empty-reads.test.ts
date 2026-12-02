import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { openStore, ObjectsStore } from "../src/store/store.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { str } from "../src/contracts/index.ts";
import { defineTable } from "../src/store/table.ts";
import { prepareTables } from "../src/store/table-migration.ts";
import { TableChanges } from "../src/store/table-changes.ts";
import { TableHandle } from "../src/store/table-handle.ts";
import type { StagedWrite } from "../src/store/step.ts";
const fence = { admit: () => true, adopt() {} };
async function fixture() {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the SQLite store");
	return store;
}
test("pending table versions fence old readers and an old announcement cannot remove its replacement", async () => {
	const store = await fixture();
	try {
		expect(store.tableVersion("owned:notes")).toBeUndefined();
		const first = store.announceTable("owned:notes", 2);
		expect(store.tableVersion("owned:notes")).toBe(2);
		const second = store.announceTable("owned:notes", 3);
		first();
		expect(store.tableVersion("owned:notes")).toBe(3);
		second();
		expect(store.tableVersion("owned:notes")).toBeUndefined();
		const definition = defineTable("notes", { version: 4, columns: { id: str(), text: str() }, key: ["id"] });
		await prepareTables([{ definition, table: "owned:notes" }], store, fence, "owned", context);
		const pending = store.announceTable("owned:notes", 5);
		expect(store.tableVersion("owned:notes")).toBe(5);
		pending();
		expect(store.tableVersion("owned:notes")).toBe(4);
	} finally {
		await store.close(context);
	}
});
test("transaction reads fall back to committed rows and updating an absent key creates no row", async () => {
	const store = await fixture();
	const definition = defineTable("notes", { version: 1, columns: { id: str(), text: str() }, key: ["id"] });
	const owner = {
		label: "owned",
		scope: {},
		assertLive() {},
		fail(error: Error) {
			throw error;
		},
	};
	try {
		await prepareTables([{ definition, table: "owned:notes" }], store, fence, "owned", context);
		const handle = new TableHandle(definition, "owned:notes", store, owner);
		const initial: StagedWrite[] = [];
		new TableChanges(handle, initial).put({ id: "saved", text: "committed" });
		await store.commit(initial, fence, context);
		const writes: StagedWrite[] = [],
			changes = new TableChanges(handle, writes);
		expect(await changes.get({ id: "saved" }, context)).toEqual({ id: "saved", text: "committed" });
		expect(await changes.get({ id: "absent" }, context)).toBeUndefined();
		changes.update({ id: "absent" }, { text: "ignored" });
		expect(await changes.get({ id: "absent" }, context)).toBeUndefined();
		changes.delete({ id: "saved" });
		changes.update({ id: "saved" }, { text: "still absent" });
		expect(await changes.get({ id: "saved" }, context)).toBeUndefined();
		await store.commit(writes, fence, context);
		expect(await handle.get({ id: "saved" }, context)).toBeUndefined();
		expect(await handle.get({ id: "absent" }, context)).toBeUndefined();
	} finally {
		await store.close(context);
	}
});
