import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, sqliteBackend } from "@ark/core/store";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StorageRequestError } from "../src/errors.ts";
import { idFromNumber } from "../src/identifiers.ts";
import { IndexedDbStorage } from "../src/storage/indexeddb.ts";
import { openNodeJsonlStorage } from "../src/storage/jsonl/node.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { StoreStorage } from "../src/storage/store/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import type {
	ConversationId,
	Cursor,
	DocumentId,
	EntryId,
	Storage,
	SubmissionId,
	SubmissionRecord,
	TaskId,
	TaskQuery,
	TaskRecord,
	DocumentCreate,
} from "../src/types.ts";

afterEach(() => vi.unstubAllGlobals());

for (const backend of ["memory", "sqlite", "indexeddb", "jsonl", "store"] as const) {
	async function fixture() {
		const directory = await mkdtemp(join(tmpdir(), "ark-storage-boundaries-"));
		vi.stubGlobal("IDBKeyRange", IDBKeyRange);
		const store =
			backend === "store"
				? await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context)
				: undefined;
		const storage: Storage =
			backend === "memory"
				? new MemoryStorage()
				: backend === "sqlite"
					? await openNodeSqliteStorage(join(directory, "session.sqlite"))
					: backend === "indexeddb"
						? await IndexedDbStorage.open("query-boundaries", { indexedDB: new IDBFactory() })
						: backend === "store" && store
							? await StoreStorage.open(store, "query-boundaries", context)
							: await openNodeJsonlStorage(directory, context);
		return {
			storage,
			async [Symbol.asyncDispose]() {
				try {
					await storage.close(context);
				} finally {
					try {
						await store?.close(context);
					} finally {
						await rm(directory, { recursive: true, force: true });
					}
				}
			},
		};
	}

	describe(`${backend} query boundaries`, () => {
		it("keeps only the final task and submission indexes after repeated writes in one batch", async () => {
			await using app = await fixture();
			const { storage } = app;
			const conversationId = await storage.mintId<ConversationId>();
			await commitWrites(storage, [{ type: "conversation", value: { id: conversationId } }], context);
			const id = await storage.mintId<TaskId<JsonValue>>();
			const pending: TaskRecord<JsonValue, JsonValue, JsonValue> = {
				id,
				conversationId,
				kind: "index-update",
				version: 1,
				input: null,
				background: false,
				abortRequested: false,
				state: { status: "pending", checkpoint: { phase: "ready" } },
			};
			const running: typeof pending = { ...pending, state: { status: "running", checkpoint: { phase: "work" } } };
			const queued: SubmissionRecord = {
				id: await storage.mintId<SubmissionId>(),
				conversationId,
				requestId: "old",
				type: "input",
				status: "queued",
			};
			const inputId = await storage.mintId<EntryId>();
			const placed: SubmissionRecord = { ...queued, requestId: "new", status: "placed", entry: inputId };
			const retained: SubmissionRecord = { ...queued, id: await storage.mintId<SubmissionId>() };
			await commitWrites(
				storage,
				[
					{ type: "entry", value: { id: inputId, conversationId, kind: "input" } },
					{ type: "task", value: pending },
					{ type: "task", value: running },
					{ type: "submission", value: queued },
					{ type: "submission", value: retained },
					{ type: "submission", value: placed },
				],
				context,
			);
			expect(await storage.task(id, context)).toEqual(running);
			expect((await storage.scanTasks({ status: "pending" }, 5, undefined, context)).items).toEqual([]);
			expect((await storage.scanTasks({ status: "running" }, 5, undefined, context)).items).toEqual([running]);
			expect(await storage.submissionByRequest(conversationId, "old", context)).toEqual(retained);
			expect(await storage.submissionByRequest(conversationId, "new", context)).toEqual(placed);
			expect((await storage.scanSubmissions({ status: "queued" }, 5, undefined, context)).items).toEqual([retained]);
			expect((await storage.scanSubmissions({ status: "placed" }, 5, undefined, context)).items).toEqual([placed]);
		});

		it("refuses conflicting record types atomically and stores only the accepted prefix of a group", async () => {
			await using app = await fixture();
			const { storage } = app;
			const conversationId = await storage.mintId<ConversationId>();
			const initial = await commitWrites(storage, [{ type: "conversation", value: { id: conversationId } }], context);
			const id = await storage.mintId<TaskId<JsonValue>>();
			const task: TaskRecord<JsonValue, JsonValue, JsonValue> = {
				id,
				conversationId,
				kind: "record-owner",
				version: 1,
				input: null,
				background: false,
				abortRequested: false,
				state: { status: "pending", checkpoint: { phase: "ready" } },
			};
			const submission: SubmissionRecord = {
				id: idFromNumber<SubmissionId>(id),
				conversationId,
				type: "input",
				status: "queued",
			};
			const entryId = idFromNumber<EntryId>(100000);
			const entry = { type: "entry", value: { id: entryId, conversationId, kind: "refused" } } as const;
			const receipts: { index: number; seq: number }[] = [];
			const refused = await storage.commit(
				[[entry, { type: "task", value: task }, { type: "submission", value: submission }]],
				(index, seq) => receipts.push({ index, seq }),
				context,
			);
			expect(refused).toMatchObject({ kind: "refused", stored: 0, refused: expect.any(Error) });
			expect(receipts).toEqual([]);
			expect(await storage.task(id, context)).toBeUndefined();
			expect(await storage.submission(submission.id, context)).toBeUndefined();
			expect(await storage.entry(entryId, context)).toBeUndefined();
			expect(await commitWrites(storage, [{ type: "task", value: task }], context)).toBe(initial + 1);
			const updated = { ...task, abortRequested: true };
			const tail = idFromNumber<ConversationId>(100001);
			const prefix = await storage.commit(
				[
					[{ type: "task", value: updated }],
					[entry, { type: "submission", value: submission }],
					[{ type: "conversation", value: { id: tail } }],
				],
				(index, seq) => receipts.push({ index, seq }),
				context,
			);
			expect(prefix).toMatchObject({ kind: "refused", stored: 1, refused: expect.any(Error) });
			expect(receipts).toEqual([{ index: 0, seq: initial + 2 }]);
			expect(await storage.task(id, context)).toEqual(updated);
			expect(await storage.submission(submission.id, context)).toBeUndefined();
			expect(await storage.entry(entryId, context)).toBeUndefined();
			expect(await storage.conversation(tail, context)).toBeUndefined();
			const nextId = await storage.mintId<EntryId>();
			expect(nextId).toBeGreaterThan(id);
			await commitWrites(storage, [{ type: "entry", value: { id: nextId, conversationId, kind: "after" } }], context);
			expect((await storage.entry(nextId, context))?.entry.kind).toBe("after");
		});

		it("combines task filters and paginates both directions without duplicating or omitting matches", async () => {
			await using app = await fixture();
			const { storage } = app;
			const first = await storage.mintId<ConversationId>(),
				second = await storage.mintId<ConversationId>();
			await commitWrites(
				storage,
				[first, second].map((id) => ({ type: "conversation", value: { id } })),
				context,
			);
			const specs = [
				[first, "alpha", "pending", false, false],
				[first, "alpha", "pending", true, true],
				[second, "alpha", "terminal", false, true],
				[second, "beta", "pending", true, false],
				[first, "beta", "terminal", false, false],
				[first, "beta", "running", true, true],
			] as const;
			const tasks: TaskRecord<JsonValue, JsonValue, JsonValue>[] = [];
			for (const [conversationId, kind, status, background, abortRequested] of specs) {
				const record = {
					id: await storage.mintId<TaskId<JsonValue>>(),
					conversationId,
					kind,
					version: 1,
					input: null,
					background,
					abortRequested,
				};
				if (status === "terminal")
					tasks.push({ ...record, state: { status, outcome: { status: "completed", result: null } } });
				else tasks.push({ ...record, state: { status, checkpoint: { phase: "ready" } } });
			}
			await commitWrites(
				storage,
				tasks.map((value) => ({ type: "task", value })),
				context,
			);
			const queries: [TaskQuery, readonly number[]][] = [
				[{}, [0, 1, 2, 3, 4, 5]],
				[{ conversationId: first }, [0, 1, 4, 5]],
				[{ kind: "alpha" }, [0, 1, 2]],
				[{ status: "pending" }, [0, 1, 3]],
				[{ abortRequested: true }, [1, 2, 5]],
				[{ abortRequested: false }, [0, 3, 4]],
				[{ background: false }, [0, 2, 4]],
				[{ background: true }, [1, 3, 5]],
				[{ conversationId: first, kind: "beta" }, [4, 5]],
				[{ status: "pending", conversationId: second }, [3]],
				[{ status: "pending", conversationId: first, kind: "alpha", abortRequested: true, background: true }, [1]],
				[{ status: "running", abortRequested: false }, []],
			];
			for (const [query, indices] of queries)
				for (const order of ["ascending", "descending"] as const)
					for (const limit of [1, 2]) {
						const seen: number[] = [],
							cursors = new Set<string>();
						let cursor: Cursor | undefined;
						do {
							const page = await storage.scanTasks({ ...query, order }, limit, cursor, context);
							expect(page.items.length).toBeLessThanOrEqual(limit);
							seen.push(...page.items.map(({ id }) => id));
							cursor = page.next;
							if (cursor) {
								const key = JSON.stringify(cursor);
								expect(cursors.has(key)).toBe(false);
								cursors.add(key);
								expect(cursors.size).toBeLessThanOrEqual(tasks.length);
							}
						} while (cursor);
						const expected = indices.map((index) => tasks[index]!.id);
						expect(seen).toEqual(order === "ascending" ? expected : expected.reverse());
					}
		});

		it("rejects invalid cursors for every scan and remains usable after request errors", async () => {
			await using app = await fixture();
			const { storage } = app,
				id = await storage.mintId<ConversationId>();
			await commitWrites(storage, [{ type: "conversation", value: { id } }], context);
			for (const after of ["invalid", 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
				const cursor: Cursor = { after };
				const scans = [
					() => storage.scanConversations({}, 2, cursor, context),
					() => storage.scanEntries({ conversationId: id }, 2, cursor, context),
					() => storage.scanTasks({}, 2, cursor, context),
					() => storage.scanSubmissions({}, 2, cursor, context),
					() => storage.scanDocuments({ scope: { kind: "session" }, at: "current" }, 2, cursor, context),
				];
				for (const scan of scans) await expect(scan()).rejects.toBeInstanceOf(StorageRequestError);
			}
			const absent = await storage.mintId<ConversationId>();
			await expect(storage.scanEntries({ conversationId: absent }, 1, undefined, context)).rejects.toBeInstanceOf(
				StorageRequestError,
			);
			expect((await storage.scanConversations({}, 5, undefined, context)).items).toEqual([{ id }]);
		});

		it("rejects malformed scan orders and conflicting continuations without changing stored records", async () => {
			await using app = await fixture();
			const { storage } = app;
			const id = await storage.mintId<ConversationId>();
			await commitWrites(storage, [{ type: "conversation", value: { id } }], context);
			const scans = [
				{ method: storage.scanConversations, query: {} },
				{ method: storage.scanEntries, query: { conversationId: id } },
				{ method: storage.scanTasks, query: {} },
				{ method: storage.scanSubmissions, query: {} },
			];
			for (const { method, query } of scans) {
				for (const order of [null, false, 2, "sideways"]) {
					await expect(
						Reflect.apply(method, storage, [{ ...query, order }, 2, undefined, context]),
						`${method.name}: query order ${String(order)}`,
					).rejects.toBeInstanceOf(StorageRequestError);
					await expect(Reflect.apply(method, storage, [query, 2, { after: 0, order }, context])).rejects.toBeInstanceOf(
						StorageRequestError,
					);
				}
				await expect(
					Reflect.apply(method, storage, [
						{ ...query, order: "ascending" },
						2,
						{ after: 0, order: "descending" },
						context,
					]),
				).rejects.toBeInstanceOf(StorageRequestError);
			}
			expect((await storage.scanConversations({}, 2, { after: 0 }, context)).items).toEqual([{ id }]);
			const later = await storage.mintId<ConversationId>();
			await commitWrites(storage, [{ type: "conversation", value: { id: later } }], context);
			expect((await storage.scanConversations({}, 3, undefined, context)).items).toEqual([{ id }, { id: later }]);
		});

		it("rejects nonnumeric entry IDs in the scoped overload and permits later reads and writes", async () => {
			await using app = await fixture();
			const { storage } = app;
			const conversationId = await storage.mintId<ConversationId>();
			const id = await storage.mintId<EntryId>();
			const entry = { id, conversationId, kind: "retained", data: { value: 7 } };
			const seq = await commitWrites(
				storage,
				[
					{ type: "conversation", value: { id: conversationId } },
					{ type: "entry", value: entry },
				],
				context,
			);
			for (const malformed of [undefined, null, {}, String(id), false])
				await expect(
					Reflect.apply(storage.entry, storage, [conversationId, malformed, context]),
				).rejects.toBeInstanceOf(StorageRequestError);
			expect(await storage.entry(conversationId, id, context)).toEqual({ entry, commitSeq: seq });
			const next = { ...entry, id: await storage.mintId<EntryId>(), data: { value: 8 } };
			const nextSeq = await commitWrites(storage, [{ type: "entry", value: next }], context);
			expect(nextSeq).toBe(seq + 1);
			expect(await storage.entry(next.id, context)).toEqual({ entry: next, commitSeq: nextSeq });
		});

		it("combines conversation ownership filters and returns no rows for conflicting owners", async () => {
			await using app = await fixture();
			const { storage } = app;
			const parent = await storage.mintId<ConversationId>();
			const taskId = await storage.mintId<TaskId<JsonValue>>();
			const child = await storage.mintId<ConversationId>();
			const other = await storage.mintId<ConversationId>();
			const task: TaskRecord<JsonValue, JsonValue, JsonValue> = {
				id: taskId,
				conversationId: parent,
				kind: "owner-filter",
				version: 1,
				input: null,
				background: false,
				abortRequested: false,
				state: { status: "pending", checkpoint: { phase: "ready" } },
			};
			const owned = { id: child, owner: { conversationId: parent, taskId } };
			await commitWrites(
				storage,
				[
					{ type: "conversation", value: { id: parent } },
					{ type: "conversation", value: { id: other } },
					{ type: "task", value: task },
					{ type: "conversation", value: owned },
				],
				context,
			);
			for (const query of [
				{ ownerConversationId: parent },
				{ ownerTaskId: taskId },
				{ ownerTaskId: taskId, ownerConversationId: parent },
			])
				expect((await storage.scanConversations(query, 5, undefined, context)).items).toEqual([owned]);
			expect(
				(await storage.scanConversations({ ownerTaskId: taskId, ownerConversationId: other }, 5, undefined, context))
					.items,
			).toEqual([]);
			expect((await storage.scanConversations({ ownerConversationId: other }, 5, undefined, context)).items).toEqual(
				[],
			);
			expect(await storage.task(taskId, context)).toEqual(task);
		});

		it("keeps document values and revision counters intact after unknown, duplicate and retired writes", async () => {
			await using app = await fixture();
			const { storage } = app,
				id = await storage.mintId<DocumentId>(),
				conversationId = await storage.mintId<ConversationId>();
			await commitWrites(storage, [{ type: "conversation", value: { id: conversationId } }], context);
			await expect(
				commitWrites(
					storage,
					[{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 1 } } }],
					context,
				),
			).rejects.toThrow("Unknown document");
			const record = {
				id,
				kind: "boundary",
				scope: { kind: "conversation" as const, conversationId },
				history: "rewindable" as const,
				fork: "asOf" as const,
			};
			const createdAt = await commitWrites(
				storage,
				[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 1 } } }],
				context,
			);
			await expect(
				commitWrites(
					storage,
					[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 2 } } }],
					context,
				),
			).rejects.toThrow();
			const before = await storage.document(id, "current", context);
			expect(before).toMatchObject({ version: 1, value: { count: 1 }, deltasSinceBase: 0 });
			const retiredAt = await commitWrites(storage, [{ type: "document.retire", id }], context);
			await expect(
				commitWrites(
					storage,
					[{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 3 } } }],
					context,
				),
			).rejects.toThrow("retired");
			expect(await storage.document(id, createdAt, context)).toEqual({
				record: { ...record, createdAt, retiredAt },
				version: 1,
				value: { count: 1 },
				deltasSinceBase: 0,
			});
			expect(await storage.document(id, "current", context)).toBeUndefined();
			expect(await storage.findDocument({ kind: "boundary", scope: record.scope }, "current", context)).toBeUndefined();
			expect(await commitWrites(storage, [], context)).toBe(retiredAt + 1);
		});

		it("refuses a document copy from before creation without publishing it, then accepts a valid historical copy", async () => {
			await using app = await fixture();
			const { storage } = app;
			const parent = await storage.mintId<ConversationId>();
			const child = await storage.mintId<ConversationId>();
			const id = await storage.mintId<DocumentId>();
			const copiedId = await storage.mintId<DocumentId>();
			const beforeCreation = await commitWrites(
				storage,
				[
					{ type: "conversation", value: { id: parent } },
					{ type: "conversation", value: { id: child } },
				],
				context,
			);
			const record: DocumentCreate = {
				id,
				kind: "historical-copy",
				scope: { kind: "conversation", conversationId: parent },
				history: "rewindable",
				fork: "asOf",
			};
			const createdAt = await commitWrites(
				storage,
				[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 7 } } }],
				context,
			);
			const target: DocumentCreate = {
				...record,
				id: copiedId,
				scope: { kind: "conversation", conversationId: child },
			};
			await expect(
				commitWrites(storage, [{ type: "document.copy", record: target, source: { id, at: beforeCreation } }], context),
			).rejects.toThrow();
			expect(await storage.document(copiedId, "current", context)).toBeUndefined();
			expect(await storage.findDocument(target, "current", context)).toBeUndefined();
			expect(await storage.document(id, "current", context)).toMatchObject({ version: 1, value: { count: 7 } });
			const copiedAt = await commitWrites(
				storage,
				[{ type: "document.copy", record: target, source: { id, at: createdAt } }],
				context,
			);
			expect(copiedAt).toBe(createdAt + 1);
			expect(await storage.document(copiedId, "current", context)).toEqual({
				record: { ...target, createdAt: copiedAt },
				version: 1,
				value: { count: 7 },
				deltasSinceBase: 0,
			});
		});

		it("limits fork history by both the fork point and the caller's minimum entry", async () => {
			await using app = await fixture();
			const { storage } = app,
				parent = await storage.mintId<ConversationId>(),
				child = await storage.mintId<ConversationId>();
			const one = await storage.mintId<EntryId>(),
				two = await storage.mintId<EntryId>(),
				three = await storage.mintId<EntryId>();
			await commitWrites(
				storage,
				[
					{ type: "conversation", value: { id: parent } },
					{ type: "entry", value: { id: one, conversationId: parent, kind: "before" } },
					{ type: "entry", value: { id: two, conversationId: parent, kind: "after" } },
					{ type: "conversation", value: { id: child, parent: { conversationId: parent, at: one } } },
					{ type: "entry", value: { id: three, conversationId: child, kind: "child" } },
				],
				context,
			);
			for (const order of ["ascending", "descending"] as const) {
				expect(
					(
						await storage.scanEntries({ conversationId: child, minEntryId: two, order }, 2, undefined, context)
					).items.map(({ id }) => id),
				).toEqual([three]);
				expect(
					(
						await storage.scanEntries(
							{ conversationId: child, minEntryId: two, maxEntryId: two, order },
							2,
							undefined,
							context,
						)
					).items,
				).toEqual([]);
			}
			expect(
				(await storage.scanEntries({ conversationId: child }, 1, undefined, context)).items.map(({ id }) => id),
			).toEqual([three]);
		});
	});
}
