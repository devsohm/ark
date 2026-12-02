import { expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { int, str } from "../src/contracts/index.ts";
import { ObjectsError } from "../src/data/errors.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { Batch } from "../src/state/batch.ts";
import { defineTable, openStore, sqliteBackend, StoreOwnerTables } from "../src/store/index.ts";
import { TableHandle } from "../src/store/table-handle.ts";
import { query } from "../src/store/query.ts";
import { refusalOf } from "../src/store/refusal.ts";
import { checkLiveQuery } from "../src/store/live-query.ts";

test("storage refusal distinguishes check constraints, closed storage and unrelated failures", () => {
	for (const error of [
		new ObjectsError({ code: "released", reason: "closed", message: "closed" }),
		new ObjectsError({ code: "unavailable", reason: "storage_failed", message: "failed" }),
	])
		expect(refusalOf(error, "write")).toBeUndefined();
	for (const error of [
		Object.assign(new Error("constraint"), { errcode: 275 }),
		new Error("CHECK constraint failed"),
		"CHECK constraint failed",
	])
		expect(refusalOf(error, "write")).toMatchObject({ kind: "check", error: { code: "invalid", cause: error } });
	for (const error of [null, undefined, 4, new Error("other"), { errcode: 1 }])
		expect(refusalOf(error, "write")).toMatchObject({ kind: "broken", error: { code: "unavailable", cause: error } });
});

test("a shared Store accepts one publication batch and separates its lifetime from adapters", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	const batch = new Batch(() => {}, undefined),
		failed: unknown[] = [];
	try {
		expect(store.batch).toBeUndefined();
		store.attach({
			batch,
			failed(error) {
				failed.push(error);
			},
		});
		expect(store.batch).toBe(batch);
		expect(() => store.attach({ batch, failed() {} })).toThrow("already attached");
		await store.settled();
		store.detach();
		expect(store.batch).toBeUndefined();
		expect(failed).toEqual([]);
	} finally {
		await store.close(context);
	}
});

test("table reads validate query ownership, stream pages and surface stale table versions", async () => {
	const database = await openNodeSqliteDatabase(":memory:"),
		store = await openStore(sqliteBackend(database), context);
	const claimant = { label: "table" },
		owned = new StoreOwnerTables(store, "reader", claimant);
	const definition = defineTable("rows", { version: 1, columns: { id: int(), value: str() }, key: ["id"] });
	const table = owned.declare(definition),
		errors: unknown[] = [];
	const handle = new TableHandle(definition, table.sql.table, store, {
		label: "table",
		scope: {},
		assertLive() {},
		fail(error) {
			errors.push(error);
		},
	});
	try {
		await owned.prepare(context);
		const q = query(definition);
		expect(await handle.get({ id: 0 }, context)).toBeUndefined();
		const writes = Array.from({ length: 101 }, (_, id) => table.encode({ id, value: String(id) }));
		await store.commit(
			[
				{
					order: "write",
					async apply(step) {
						return Promise.all(writes.map((row) => table.put(step, row)));
					},
				},
			],
			{ admit: () => true, adopt() {} },
			context,
		);
		const rows = [];
		for await (const row of handle.rows(q, context)) rows.push(row);
		expect(rows).toHaveLength(101);
		expect(await handle.get({ id: 1 }, context)).toEqual({ id: 1, value: "1" });
		expect(await handle.count(q, context)).toBe(101);
		const emptyCount = vi.spyOn(database, "get").mockResolvedValueOnce(undefined);
		expect(await handle.count(q, context)).toBe(0);
		emptyCount.mockRestore();
		const other = defineTable("other", { version: 1, columns: { id: int() }, key: ["id"] });
		await expect(handle.page(query(other), 1, context)).rejects.toThrow("a query of table");
		expect(() => checkLiveQuery(definition, query(other), 1, "read")).toThrow("a query of table");
		for (const limit of [undefined, 0, -1, 1.5, Infinity, "1"])
			expect(() => checkLiveQuery(definition, q, limit, "read")).toThrow("positive integer");
		expect(() => checkLiveQuery(definition, q, 1, "read")).not.toThrow();
		const release = store.announceTable(table.sql.table, 2);
		expect(() => handle.assertVersion()).toThrow(expect.objectContaining({ reason: "version" }));
		release();
		const decoding = vi.spyOn(definition.rows, "decode").mockImplementationOnce(() => {
			throw "bad row";
		});
		expect(() => handle.decode({}, context)).toThrow(
			expect.objectContaining({ code: "unavailable", cause: "bad row" }),
		);
		decoding.mockImplementationOnce(() => {
			throw new ObjectsError({ code: "unavailable", message: "encoded failure" });
		});
		expect(() => handle.decode({}, context)).toThrow("encoded failure");
		decoding.mockRestore();
		expect(errors).toHaveLength(2);
	} finally {
		store.claims.release(claimant);
		await store.close(context);
	}
});
