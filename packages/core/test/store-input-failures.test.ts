import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { applyBatch, openStore, sqliteBackend } from "@ark/core/store";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { TABLES } from "../src/store/schema.ts";

test("a Store missing its metadata row is refused without recreating the row", async () => {
	const dir = await mkdtemp(join(tmpdir(), "store-metadata-loss-")),
		path = join(dir, "store.sqlite");
	try {
		const initial = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		await initial.close(context);
		const editor = await openNodeSqliteDatabase(path);
		try {
			await editor.run(`DELETE FROM ${TABLES.meta}`);
		} finally {
			await editor.close();
		}
		const backend = await openNodeSqliteDatabase(path);
		await expect(openStore(sqliteBackend(backend), context)).rejects.toThrow("metadata row is missing");
		await expect(backend.get("SELECT 1")).rejects.toThrow();
		const inspected = await openNodeSqliteDatabase(path);
		try {
			expect(await inspected.all(`SELECT * FROM ${TABLES.meta}`)).toEqual([]);
		} finally {
			await inspected.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test.each([null, { kind: "unknown-write" }])(
	"outbox replay refuses malformed write %j before changing its replica",
	async (value) => {
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
		const collect = async () => {
			const parts = [];
			for await (const part of store.export(context)) parts.push(part);
			return parts;
		};
		try {
			const before = await collect();
			// Recorded writes cross a JSON boundary, so use the public JavaScript call with an unchecked value.
			await expect(
				Reflect.apply(applyBatch, undefined, [store, [{ seq: 1, nextId: 2, writes: [value] }], context]),
			).rejects.toMatchObject({ code: "invalid", reason: "args" });
			expect(store.lastSeq).toBe(0);
			expect(await collect()).toEqual(before);
			await Reflect.apply(applyBatch, undefined, [store, [{ seq: 1, nextId: 2, writes: [] }], context]);
			expect(store.lastSeq).toBe(1);
			expect((await collect())[0]).toMatchObject({ kind: "manifest", lastSeq: 1, nextId: 2 });
		} finally {
			await store.close(context);
		}
	},
);

test.each(["undefined", "bigint", "circular"])(
	"replicated document data containing %s is refused without poisoning a later valid commit",
	async (kind) => {
		const cycle: { self?: unknown } = {};
		cycle.self = cycle;
		const value = kind === "undefined" ? undefined : kind === "bigint" ? 1n : cycle;
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
		const collect = async () => {
			const parts = [];
			for await (const part of store.export(context)) parts.push(part);
			return parts;
		};
		const record = {
			id: 1,
			owner: "replica",
			namespace: "state",
			kind: "notes",
			history: "latest",
			createdAt: 1,
			revision: 1,
			version: 1,
			fingerprint: "",
		};
		const write = (value: unknown) => ({
			kind: "document.create",
			record,
			base: { version: 1, fingerprint: "", value },
		});
		try {
			const before = await collect();
			await expect(
				Reflect.apply(applyBatch, undefined, [store, [{ seq: 1, nextId: 2, writes: [write(value)] }], context]),
			).rejects.toMatchObject({ code: "invalid", reason: "args" });
			expect(store.lastSeq).toBe(0);
			expect(await collect()).toEqual(before);
			await Reflect.apply(applyBatch, undefined, [
				store,
				[{ seq: 1, nextId: 2, writes: [write({ count: 3 })] }],
				context,
			]);
			expect(store.lastSeq).toBe(1);
			expect(await collect()).toContainEqual(
				expect.objectContaining({
					kind: "document.create",
					record: expect.objectContaining({ id: 1, owner: "replica" }),
				}),
			);
		} finally {
			await store.close(context);
		}
	},
);
