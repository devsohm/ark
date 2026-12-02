import { applyBatch, importStore, openStore, sqliteBackend, type ArchivePart, type Store } from "@ark/core/store";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { expect, test } from "vitest";
import { createSession, defineDoc } from "../src/index.ts";
import { StoreStorage } from "../src/storage/store/index.ts";

const Counter = defineDoc({
	kind: "shared-counter",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});

async function archive(store: Store) {
	const parts: ArchivePart[] = [];
	for await (const part of store.export(context)) parts.push(part);
	return parts;
}

test.each(["archive", "outbox"] as const)(
	"restoring shared storage through its %s preserves document history, head markers and allocation",
	async (mode) => {
		const source = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context, { outbox: true });
		const storage = await StoreStorage.open(source, "restored-view", context);
		const session = createSession(storage);
		let restored: Store | undefined;
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			const point = await session.commit(async (tx) => {
				(await tx.doc(Counter, conversation.id)).count = 4;
				return tx.appendEntry(conversation.id, { kind: "first" });
			}, context);
			const marker = await session.commit(async (tx) => {
				(await tx.doc(Counter, conversation.id)).count = 9;
				return tx.appendEntry(conversation.id, { kind: "head", head: point.id });
			}, context);
			await session.close(context);
			const exported = await archive(source);
			if (mode === "archive")
				restored = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), exported, context);
			else {
				restored = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
				if (!source.outbox) throw new Error("The source did not enable its outbox");
				await applyBatch(
					restored as Parameters<typeof applyBatch>[0],
					await source.outbox.read(0, 100, context),
					context,
				);
			}
			expect(await archive(restored)).toEqual(exported);
			const copy = await StoreStorage.open(restored, "restored-view", context);
			const reopened = createSession(copy);
			try {
				expect(await reopened.snapshot(Counter, conversation.id, context)).toEqual({ count: 9 });
				expect(await reopened.snapshotAsOf(Counter, conversation.id, point.id, context)).toEqual({ count: 4 });
				expect(await copy.findLatestHeadMarker(conversation.id, undefined, context)).toEqual(marker);
				expect(await copy.findLatestHeadMarker(conversation.id, point.id, context)).toBeUndefined();
				const id = await copy.mintId();
				expect(id).toBeGreaterThan(marker.id);
			} finally {
				await reopened.close(context);
			}
		} finally {
			await session.close(context);
			await restored?.close(context);
			await source.close(context);
		}
	},
);

test("StoreStorage publishes through an application-owned Core batch without an object host", async () => {
	const { Batch } = await import("@ark/core/state/internal");
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		batch = new Batch(() => {}, undefined);
	const storage = await StoreStorage.open(store, "batched-publication", context),
		published: boolean[] = [];
	try {
		store.attach({
			batch,
			failed(error) {
				throw error;
			},
		});
		storage.publishing(() => published.push(batch.running), context);
		expect(published).toEqual([true]);
		expect(batch.running).toBe(false);
	} finally {
		store.detach();
		await storage.close(context);
		await store.close(context);
	}
});

test("shared Store catalog additions publish inside a normal queued commit", async () => {
	const { StoreOwnerTables, defineTable, int } = await import("@ark/core/store");
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		claimant = { label: "catalog" };
	try {
		const owner = new StoreOwnerTables(store, "catalog", claimant);
		owner.declare(defineTable("before", { version: 1, columns: { id: int() }, key: ["id"] }));
		await owner.prepare(context);
		const record = store.table("catalog:before");
		expect(record).toBeDefined();
		if (!record) throw Error("Missing prepared catalog entry");
		await Promise.all(
			["after", "third"].map((name) =>
				store.commit(
					[
						{
							order: "write",
							async apply(step) {
								const { indexes: _indexes, ...schema } = record;
								const write = { kind: "table", ...schema, table: `catalog:${name}` } as const;
								const { applyWrite } = await import("@ark/core/store/applier");
								await applyWrite(step, write, "catalog");
								return [write];
							},
						},
					],
					{ admit: () => true, adopt() {} },
					context,
				),
			),
		);

		expect(store.table("catalog:after")?.version).toBe(1);
	} finally {
		store.claims.release(claimant);
		await store.close(context);
	}
});
