import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../src/context/index.ts";
import type { SqliteExecutor } from "../src/sqlite/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { createDocument } from "../src/store/engine.ts";
import { applyStoreSchema, TABLES } from "../src/store/schema.ts";
import { ObjectsStore, openStore } from "../src/store/store.ts";
import { str } from "../src/contracts/index.ts";
import { defineTable } from "../src/store/table.ts";
import { stageTable } from "../src/store/table-writes.ts";

const fence = { admit: () => true, adopt() {} };

const document = (key: string) =>
	createDocument(
		{ owner: "boundary", namespace: "notes", kind: "value", key },
		{ version: 1, fingerprint: "v1", value: { key } },
		JSON.stringify({ key }),
	);

async function memory(lastSeq = 0) {
	const db = await openNodeSqliteDatabase(":memory:");
	if (lastSeq) {
		await applyStoreSchema(db);
		await db.run(`UPDATE ${TABLES.meta} SET last_seq = ? WHERE singleton = 1`, lastSeq);
	}
	const store = await openStore(sqliteBackend(db), context);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
	return { db, store };
}

it.each([false, true])(
	"an aborted open closes its database and retains its original error, close fails=%s",
	async (failClose) => {
		const db = await openNodeSqliteDatabase(":memory:");
		const cancelled = withCancel(context),
			failure = new Error("Opening cancelled"),
			close = db.close.bind(db);
		let closes = 0;
		db.close = async () => {
			closes++;
			await close();
			if (failClose) throw new Error("Database close failed");
		};
		cancelled.cancel(failure);
		await expect(openStore(sqliteBackend(db), cancelled.context)).rejects.toBe(failure);
		expect(closes).toBe(1);
		await expect(db.get("SELECT 1")).rejects.toThrow();
	},
);

it("disabling and reenabling the outbox retains data and starts a new replication floor", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-outbox-switch-"));
	const file = join(directory, "store.sqlite");
	let db = await openNodeSqliteDatabase(file);
	let opened = await openStore(sqliteBackend(db), context, { outbox: true });
	try {
		if (!(opened instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
		await opened.commit([document("before")], fence, context);
		expect((await opened.outbox?.read(0, 10, context))?.map((item) => item.seq)).toEqual([1]);
		await opened.close(context);
		db = await openNodeSqliteDatabase(file);
		opened = await openStore(sqliteBackend(db), context, { outbox: false });
		if (!(opened instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
		expect(opened.outbox).toBeUndefined();
		expect(await db.get(`SELECT count(*) AS count FROM ${TABLES.outbox}`)).toEqual({ count: 0 });
		await opened.commit([document("disabled")], fence, context);
		await opened.close(context);
		db = await openNodeSqliteDatabase(file);
		opened = await openStore(sqliteBackend(db), context, { outbox: true });
		if (!(opened instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
		expect(opened.outbox?.floor).toBe(2);
		await opened.commit([document("after")], fence, context);
		expect((await opened.outbox?.read(2, 10, context))?.map((item) => item.seq)).toEqual([3]);
		expect(await db.all(`SELECT key FROM ${TABLES.documents} ORDER BY id`)).toEqual([
			{ key: "before" },
			{ key: "disabled" },
			{ key: "after" },
		]);
	} finally {
		await opened.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

it.each([false, true])(
	"an adoption failure preserves committed data and stops the Store, writes=%s",
	async (writes) => {
		const { db, store } = await memory();
		const failure = new Error("Publication failed");
		try {
			await expect(
				store.commit(
					writes ? [document("kept")] : [],
					{
						admit: () => true,
						adopt() {
							throw failure;
						},
					},
					context,
				),
			).rejects.toMatchObject({ code: "unavailable", reason: "storage_failed", cause: failure });
			expect(store.lastSeq).toBe(writes ? 1 : 0);
			expect(await db.all(`SELECT key FROM ${TABLES.documents}`)).toEqual(writes ? [{ key: "kept" }] : []);
			await expect(store.commit([document("never")], fence, context)).rejects.toMatchObject({
				reason: "storage_failed",
			});
		} finally {
			await store.close(context);
		}
	},
);

it.each([0, 1])("a failed adoption at group position %s retains the whole durable group", async (failAt) => {
	const { db, store } = await memory();
	const calls: number[] = [],
		failure = new Error("Group publication failed");
	try {
		const results = await Promise.allSettled(
			["one", "two", "three"].map((key, index) =>
				store.commit(
					[document(key)],
					{
						admit: () => true,
						adopt(seq) {
							calls.push(seq);
							if (index === failAt) throw failure;
						},
					},
					context,
				),
			),
		);
		expect(results.map((result) => result.status)).toEqual(
			failAt === 0 ? ["rejected", "rejected", "rejected"] : ["fulfilled", "rejected", "rejected"],
		);
		for (const result of results)
			if (result.status === "rejected")
				expect(result.reason).toMatchObject({ reason: "storage_failed", cause: failure });
		expect(calls).toEqual(failAt === 0 ? [1] : [1, 2]);
		expect(store.lastSeq).toBe(3);
		expect(await db.all(`SELECT key FROM ${TABLES.documents} ORDER BY id`)).toEqual([
			{ key: "one" },
			{ key: "two" },
			{ key: "three" },
		]);
	} finally {
		await store.close(context);
	}
});

it("a lost group acknowledgement refuses every receipt without repeating its stored writes", async () => {
	const { db, store } = await memory();
	const transact = db.transaction.bind(db),
		failure = new Error("Commit acknowledgement lost"),
		adopted: number[] = [];
	db.transaction = async (work) => {
		await transact(work);
		throw failure;
	};
	try {
		const result = await Promise.allSettled(
			["one", "two"].map((key) =>
				store.commit(
					[document(key)],
					{
						admit: () => true,
						adopt: (seq) => {
							adopted.push(seq);
						},
					},
					context,
				),
			),
		);
		for (const item of result)
			expect(item).toMatchObject({ status: "rejected", reason: { reason: "storage_failed", cause: failure } });
		expect(adopted).toEqual([]);
		expect(await db.all(`SELECT key FROM ${TABLES.documents} ORDER BY id`)).toEqual([{ key: "one" }, { key: "two" }]);
		expect(await db.get(`SELECT last_seq FROM ${TABLES.meta}`)).toEqual({ last_seq: 2 });
		await expect(store.commit([document("never")], fence, context)).rejects.toMatchObject({ reason: "storage_failed" });
	} finally {
		await store.close(context);
	}
});

it.each(["exec", "run", "runCounted"] as const)(
	"a hidden SQL %s failure rolls back a series instead of accepting its prefix",
	async (method) => {
		const { db, store } = await memory();
		const failure = new Error("Check refused after a failed statement"),
			receipts: number[] = [];
		try {
			await expect(
				store.commitSeries(
					[
						{ check: async () => {}, writes: [document("rolled-back")] },
						{
							check: async (step) => {
								await step.executor[method]("SELECT * FROM missing_boundary_table").catch(() => {});
								throw failure;
							},
							writes: [],
						},
					],
					(index) => {
						receipts.push(index);
					},
					context,
				),
			).rejects.toBe(failure);
			expect(receipts).toEqual([]);
			expect(store.lastSeq).toBe(0);
			expect(await db.all(`SELECT key FROM ${TABLES.documents}`)).toEqual([]);
			expect(await store.commit([document("later")], fence, context)).toBe(1);
		} finally {
			await store.close(context);
		}
	},
);

it.each(["single", "group", "series"] as const)("%s writes stop at the safe sequence limit", async (mode) => {
	const start = mode === "single" ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - 1;
	const { db, store } = await memory(start);
	const receipts: number[] = [];
	const observing = {
		admit: () => true,
		adopt: (seq: number) => {
			receipts.push(seq);
		},
	};
	try {
		expect(await store.commit([], fence, context)).toBe(start);
		if (mode === "single")
			await expect(store.commit([document("never")], observing, context)).rejects.toMatchObject({
				reason: "storage_failed",
			});
		else if (mode === "series")
			await expect(
				store.commitSeries(
					[
						{ check: async () => {}, writes: [document("one")] },
						{ check: async () => {}, writes: [document("two")] },
					],
					(_index, seq) => {
						receipts.push(seq);
					},
					context,
				),
			).rejects.toMatchObject({ reason: "storage_failed" });
		else {
			const results = await Promise.allSettled(
				["one", "two", "three"].map((key) => store.commit([document(key)], observing, context)),
			);
			expect(results).toMatchObject([
				{ status: "fulfilled", value: Number.MAX_SAFE_INTEGER },
				{ status: "rejected", reason: { reason: "storage_failed" } },
				{ status: "rejected", reason: { reason: "storage_failed" } },
			]);
		}
		expect(receipts).toEqual(mode === "group" ? [Number.MAX_SAFE_INTEGER] : []);
		expect(await db.all(`SELECT key FROM ${TABLES.documents}`)).toEqual(mode === "group" ? [{ key: "one" }] : []);
		expect(await db.get(`SELECT last_seq FROM ${TABLES.meta}`)).toEqual({
			last_seq: mode === "group" ? Number.MAX_SAFE_INTEGER : start,
		});
	} finally {
		await store.close(context);
	}
});

it("a series publishes its created table catalog before later checks and exports", async () => {
	const { db, store } = await memory();
	const table = defineTable("items", { version: 1, columns: { id: str(), text: str() }, key: ["id"] });
	try {
		expect(
			await store.commitSeries(
				[
					{
						check: async () => {},
						writes: [
							stageTable({
								kind: "table",
								table: "series:items",
								version: table.version,
								state: "ready",
								columns: table.record,
								key: table.key,
								fingerprint: table.fingerprint,
							}),
						],
					},
					{
						check: async (step) => {
							expect(step.table("series:items")?.fingerprint).toBe(table.fingerprint);
							expect(await step.all('SELECT * FROM "series:items"')).toEqual([]);
						},
						writes: [document("after-table")],
					},
				],
				() => {},
				context,
			),
		).toEqual({ kind: "stored", stored: 2 });
		expect(store.tableVersion("series:items")).toBe(1);
		expect(await db.all(`SELECT name FROM ${TABLES.tables}`)).toEqual([{ name: "series:items" }]);
		const archive = [];
		for await (const part of store.export(context)) archive.push(part);
		expect(archive).toContainEqual(expect.objectContaining({ kind: "table", table: "series:items", key: ["id"] }));
	} finally {
		await store.close(context);
	}
});

it("a failed series receipt retains the stored prefix and stops later Store work", async () => {
	const { db, store } = await memory();
	const failure = new Error("Receipt publication failed"),
		receipts: number[] = [];
	try {
		await expect(
			store.commitSeries(
				["one", "two"].map((key) => ({ check: async () => {}, writes: [document(key)] })),
				(index) => {
					receipts.push(index);
					throw failure;
				},
				context,
			),
		).rejects.toMatchObject({ reason: "storage_failed", cause: failure });
		expect(receipts).toEqual([0]);
		expect(store.lastSeq).toBe(2);
		expect(await db.all(`SELECT key FROM ${TABLES.documents} ORDER BY id`)).toEqual([{ key: "one" }, { key: "two" }]);
		await expect(store.commit([], fence, context)).rejects.toMatchObject({ reason: "storage_failed" });
	} finally {
		await store.close(context);
	}
});

it("queued commits are refused after an earlier publication fails", async () => {
	const { db, store } = await memory();
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		failure = new Error("Earlier publication failed"),
		adopted: number[] = [];
	try {
		const first = store.commit(
			[
				document("first"),
				{
					order: "write",
					apply: async () => {
						entered.resolve();
						await release.promise;
						return [];
					},
				},
			],
			{
				admit: () => true,
				adopt() {
					throw failure;
				},
			},
			context,
		);
		const firstRejected = expect(first).rejects.toMatchObject({ reason: "storage_failed", cause: failure });
		await entered.promise;
		const remaining = Promise.allSettled(
			["second", "third"].map((key) =>
				store.commit(
					[document(key)],
					{
						admit: () => true,
						adopt: (seq) => {
							adopted.push(seq);
						},
					},
					context,
				),
			),
		);
		release.resolve();
		await firstRejected;
		for (const result of await remaining)
			expect(result).toMatchObject({ status: "rejected", reason: { reason: "storage_failed" } });
		expect(adopted).toEqual([]);
		expect(await db.all(`SELECT key FROM ${TABLES.documents}`)).toEqual([{ key: "first" }]);
	} finally {
		release.resolve();
		await store.close(context);
	}
});

it.each(["read", "readTransaction", "maintain"] as const)(
	"a backend failure during %s stops later Store work",
	async (operation) => {
		const { db, store } = await memory();
		const read = async (sql: SqliteExecutor) => {
			await sql.all("SELECT * FROM absent_table");
		};
		try {
			await expect(
				operation === "maintain" ? store.maintain(read) : store[operation](read, context),
			).rejects.toMatchObject({ reason: "storage_failed" });
			await expect(store.commit([document("never")], fence, context)).rejects.toMatchObject({
				reason: "storage_failed",
			});
			expect(await db.all(`SELECT key FROM ${TABLES.documents}`)).toEqual([]);
		} finally {
			await store.close(context);
		}
	},
);

it("closing while an export waits for an admitted commit releases both operations", async () => {
	const { store } = await memory();
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	try {
		const writing = store.commit(
			[
				document("one"),
				{
					order: "write",
					apply: async () => {
						entered.resolve();
						await release.promise;
						return [];
					},
				},
			],
			fence,
			context,
		);
		await entered.promise;
		const exported = store.export(context);
		const refused = expect(exported.next()).rejects.toMatchObject({ code: "released", reason: "closed" });
		const closing = store.close(context);
		release.resolve();
		expect(await writing).toBe(1);
		await refused;
		await closing;
		await expect(store.commit([], fence, context)).rejects.toMatchObject({ code: "released", reason: "closed" });
	} finally {
		release.resolve();
		await store.close(context);
	}
});
