import { commitWrites } from "../src/conformance/commit-writes.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openStore, sqliteBackend, type Store } from "@ark/core/store";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { describe, expect, it } from "vitest";
import { idFromNumber } from "../src/identifiers.ts";
import {
	ROOT_CONVERSATION_ID,
	type ConversationId,
	type DocumentCreate,
	type DocumentId,
	type EntryId,
	type Storage,
} from "../src/types.ts";
import { StoreStorage } from "../src/storage/store/index.ts";
import { registerStorageConformance } from "../src/conformance/index.ts";
import { createModels } from "@ark/ai";
import { createRegistry, defineDoc, defineTask, Runtime } from "../src/index.ts";

registerStorageConformance({ describe, expect, it }, "shared Store storage", async (use) => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	const storage = await StoreStorage.open(store, "test", context);
	try {
		await use(storage);
	} finally {
		await storage.close(context);
		await store.close(context);
	}
});
registerStorageConformance({ describe, expect, it }, "shared Store storage after every commit reopens", async (use) => {
	const directory = await mkdtemp(join(tmpdir(), "ark-store-storage-")),
		file = join(directory, "session.sqlite");
	let store: Store, current: Storage;
	const open = async (): Promise<void> => {
		store = await openStore(sqliteBackend(await openNodeSqliteDatabase(file)), context);
		current = await StoreStorage.open(store, "test", context);
	};
	await open();
	let closed = false;
	const close = async (): Promise<void> => {
		await current.close(context);
		await store.close(context);
	};
	const commit: Storage["commit"] = async (writes, adopt, ctx) => {
		if (closed) return current.commit(writes, adopt, ctx);
		try {
			return await current.commit(writes, adopt, ctx);
		} finally {
			await close();
			await open();
		}
	};
	const facade = new Proxy(current!, {
		get(_target, property) {
			if (property === "commit") return commit;
			if (property === "close")
				return async () => {
					if (!closed) {
						closed = true;
						await close();
					}
				};
			const value: unknown = Reflect.get(current, property, current);
			return typeof value === "function" ? value.bind(current) : value;
		},
	});
	try {
		await use(facade);
	} finally {
		await facade.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});
it("isolates owners, releases claims on close, and leaves the application-owned Store open", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	try {
		const first = await StoreStorage.open(store, "one", context),
			second = await StoreStorage.open(store, "two", context);
		await expect(StoreStorage.open(store, "one", context)).rejects.toMatchObject({ code: "invalid", reason: "args" });
		await commitWrites(first, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
		expect(await second.conversation(ROOT_CONVERSATION_ID, context)).toBeUndefined();
		await first.close(context);
		const reopened = await StoreStorage.open(store, "one", context);
		expect(await reopened.conversation(ROOT_CONVERSATION_ID, context)).toEqual({
			id: ROOT_CONVERSATION_ID,
		});
		await reopened.close(context);
		await second.close(context);
	} finally {
		await store.close(context);
	}
});

it("closing storage waits for an admitted commit before releasing its owner claims", async () => {
	const database = await openNodeSqliteDatabase(":memory:");
	const transaction = database.transaction.bind(database);
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let pause = false;
	database.transaction = (job) =>
		transaction(async (executor) => {
			if (pause) {
				pause = false;
				entered.resolve();
				await release.promise;
			}
			return job(executor);
		});
	const store = await openStore(sqliteBackend(database), context);
	const storage = await StoreStorage.open(store, "closing-owner", context);
	const acknowledgements: number[] = [];
	pause = true;
	const pending = storage.commit(
		[[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }]],
		(index) => acknowledgements.push(index),
		context,
	);
	try {
		await entered.promise;
		let closed = false;
		const closing = storage.close(context).then(() => {
			closed = true;
		});
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(closed).toBe(false);
		expect(acknowledgements).toEqual([]);
		await expect(storage.mintId()).rejects.toThrow("StoreStorage is closed");
		release.resolve();
		expect(await pending).toEqual({ kind: "stored", stored: 1 });
		await closing;
		expect(acknowledgements).toEqual([0]);
		const reopened = await StoreStorage.open(store, "closing-owner", context);
		try {
			expect(await reopened.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
		} finally {
			await reopened.close(context);
		}
	} finally {
		release.resolve();
		await pending;
		await storage.close(context);
		await store.close(context);
	}
});
it("keeps storage usable after request errors and preserves a refused-kind head marker", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		storage = await StoreStorage.open(store, "test", context);
	try {
		await expect(storage.scanEntries({ conversationId: idFromNumber(999) }, 4, undefined, context)).rejects.toThrow(
			"Unknown conversation",
		);
		await expect(storage.findLatestHeadMarker(idFromNumber(999), undefined, context)).rejects.toThrow(
			"Unknown conversation",
		);
		await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
		expect(await storage.submissionByRequest(ROOT_CONVERSATION_ID, "not-submitted", context)).toBeUndefined();
		await expect(Reflect.apply(storage.entry, storage, [ROOT_CONVERSATION_ID, "invalid-id", context])).rejects.toThrow(
			"requires an entry ID",
		);
		const id = await storage.mintId<EntryId>();
		await commitWrites(
			storage,
			[
				{
					type: "entry",
					value: {
						id,
						conversationId: ROOT_CONVERSATION_ID,
						kind: "refused",
						head: id,
					},
				},
			],
			context,
		);
		expect((await storage.findLatestHeadMarker(ROOT_CONVERSATION_ID, undefined, context))?.id).toBe(id);
		expect(
			(await storage.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, 4, undefined, context)).items.map(
				(entry) => entry.kind,
			),
		).toEqual(["refused"]);
		const child = await storage.mintId<ConversationId>();
		await commitWrites(
			storage,
			[{ type: "conversation", value: { id: child, parent: { conversationId: ROOT_CONVERSATION_ID, at: id } } }],
			context,
		);
		expect(await storage.findLatestHeadMarker(child, undefined, context)).toMatchObject({
			id,
			head: id,
			conversationId: ROOT_CONVERSATION_ID,
			kind: "refused",
		});
	} finally {
		await storage.close(context);
		await store.close(context);
	}
});

it("runs isolated runtimes on one Store and recovers committed tasks after the first owner closes", async () => {
	const Total = defineDoc({
		kind: "shared-total",
		scope: "conversation",
		history: "rewindable",
		fork: "asOf",
		version: 1,
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const task = defineTask<number, { phase: "record" }, number>({
		name: "shared-increment",
		version: 1,
		initial: () => ({ phase: "record" }),
		phases: {
			async record(record, runtime, ctx) {
				await runtime.commit(async (tx) => {
					const total = await tx.doc(Total, record.conversationId);
					total.count += record.input;
					return { status: "terminal", outcome: { status: "completed", result: total.count } };
				}, ctx);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "shared-counter", tasks: [task] });
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	const runtimees: Awaited<ReturnType<typeof Runtime.open>>[] = [];
	try {
		for (const [owner, input] of [
			["first", 7],
			["second", 11],
		] as const) {
			const runtime = await Runtime.open(
				await StoreStorage.open(store, owner, context),
				{ registry, models: createModels() },
				context,
			);
			runtimees.push(runtime);
			const conversation = await runtime.root(context);
			const id = await conversation.commit(
				(tx) => tx.createTask(task, input, { ownership: { kind: "conversation" } }),
				context,
			);
			runtime.resume();
			expect((await runtime.waitForTask(id, context)).state).toEqual({
				status: "terminal",
				outcome: { status: "completed", result: input },
			});
			expect(await runtime.snapshot(Total, conversation.id, context)).toEqual({ count: input });
		}
		await runtimees[0]!.close(context);
		const reopened = await Runtime.open(
			await StoreStorage.open(store, "first", context),
			{ registry, models: createModels() },
			context,
		);
		runtimees.push(reopened);
		const conversation = await reopened.root(context);
		expect(await reopened.snapshot(Total, conversation.id, context)).toEqual({ count: 7 });
		const tasks = await reopened.commit(
			(tx) => tx.scanTasks({ conversationId: conversation.id, kind: task.definition.name }, 5),
			context,
		);
		expect(tasks.items).toHaveLength(1);
		expect(tasks.items[0]?.state).toEqual({ status: "terminal", outcome: { status: "completed", result: 7 } });
	} finally {
		for (const runtime of runtimees) await runtime.close(context);
		await store.close(context);
	}
});

it("a historical copy of a latest-only document refuses atomically and a current copy succeeds", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	const storage = await StoreStorage.open(store, "history-copy", context);
	try {
		const child = await storage.mintId<ConversationId>();
		const source = await storage.mintId<DocumentId>();
		const destination = await storage.mintId<DocumentId>();
		const record: DocumentCreate = {
			id: source,
			kind: "inspection-state",
			scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
			history: "latest",
			fork: "current",
		};
		const target: DocumentCreate = {
			...record,
			id: destination,
			scope: { kind: "conversation", conversationId: child },
		};
		const created = await commitWrites(
			storage,
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				{ type: "conversation", value: { id: child } },
				{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 1 } } },
			],
			context,
		);
		const changed = await commitWrites(
			storage,
			[{ type: "document.change", id: source, content: { kind: "base", version: 1, value: { count: 2 } } }],
			context,
		);
		const receipts: number[] = [];
		const refused = await storage.commit(
			[[{ type: "document.copy", record: target, source: { id: source, at: created } }]],
			(i) => receipts.push(i),
			context,
		);
		expect(refused).toMatchObject({ kind: "refused", stored: 0, refused: expect.any(Error) });
		expect(receipts).toEqual([]);
		expect(await storage.document(destination, "current", context)).toBeUndefined();
		expect(await storage.findDocument(target, "current", context)).toBeUndefined();
		expect((await storage.document(source, "current", context))?.value).toEqual({ count: 2 });
		const copied = await commitWrites(
			storage,
			[{ type: "document.copy", record: target, source: { id: source, at: "current" } }],
			context,
		);
		expect(copied).toBe(changed + 1);
		expect(await storage.document(destination, "current", context)).toMatchObject({
			record: { id: destination, createdAt: copied },
			version: 1,
			value: { count: 2 },
		});
	} finally {
		await storage.close(context);
		await store.close(context);
	}
});
