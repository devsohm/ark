import { commitWrites } from "../src/conformance/commit-writes.ts";
import { IDBObjectStore, IDBKeyRange, IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { IndexedDbStorage } from "../src/storage/indexeddb.ts";
import { registerStorageConformance } from "../src/conformance/index.ts";
import type { Storage, EntryId, DocumentId, ConversationId, ScanOrder } from "../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../src/types.ts";

Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, value: IDBKeyRange });

it("classifies readable database causes without relying on property membership", async () => {
	const storage = await IndexedDbStorage.open("wrapped-database-failure", { indexedDB: new IDBFactory() });
	const second = await storage.mintId<ConversationId>();
	const failure = new Proxy(new Error("storage wrapper failed", { cause: new DOMException("read failed") }), {
		has(target, key) {
			return key === "cause" ? false : Reflect.has(target, key);
		},
	});
	const get = IDBObjectStore.prototype.get;
	const reads = vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (this: IDBObjectStore, key) {
		if (this.name === "record_ids" && key === second) throw failure;
		return get.call(this, key);
	});
	const receipts: number[] = [];
	try {
		await expect(
			storage.commit(
				[
					[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }],
					[{ type: "conversation", value: { id: second } }],
				],
				(index) => receipts.push(index),
				context,
			),
		).rejects.toBe(failure);
		reads.mockRestore();
		expect(receipts).toEqual([]);
		expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toBeUndefined();
		expect(await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context)).toBe(
			1,
		);
	} finally {
		reads.mockRestore();
		await storage.close(context);
	}
});

it("retains accepted batches when range support is unavailable to a later batch", async () => {
	const storage = await IndexedDbStorage.open("missing-key-range", { indexedDB: new IDBFactory() });
	try {
		const id = await storage.mintId<DocumentId>();
		const receipts: number[] = [];
		vi.stubGlobal("IDBKeyRange", undefined);
		const result = await storage.commit(
			[
				[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }],
				[
					{
						type: "document.create",
						record: { id, kind: "settings", scope: { kind: "session" } },
						content: { kind: "base", version: 1, value: {} },
					},
				],
			],
			(_index, seq) => receipts.push(seq),
			context,
		);
		expect(result).toEqual({
			kind: "refused",
			stored: 1,
			refused: new Error("IndexedDB key ranges are not available"),
		});
		expect(receipts).toEqual([1]);
		expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
	} finally {
		vi.unstubAllGlobals();
		await storage.close(context);
	}
});

it("captures scan order once before the asynchronous database read", async () => {
	const storage = await IndexedDbStorage.open("scan-order", { indexedDB: new IDBFactory() });
	try {
		const first = await storage.mintId<ConversationId>();
		const second = await storage.mintId<ConversationId>();
		await commitWrites(
			storage,
			[first, second].map((id) => ({ type: "conversation", value: { id } })),
			context,
		);
		for (const [method, expected] of [
			["scanConversations", [second]],
			["scanTasks", []],
			["scanSubmissions", []],
		] as const) {
			let reads = 0;
			const query = {
				get order(): ScanOrder {
					return ++reads === 1 ? "descending" : "ascending";
				},
			};
			const page = await storage[method](query, 1, undefined, context);
			expect(page.items.map(({ id }) => id)).toEqual(expected);
			expect(reads).toBe(1);
		}
	} finally {
		await storage.close(context);
	}
});

it("persists the database stores, metadata and indexed record envelope", async () => {
	const indexedDB = new IDBFactory();
	const storage = await IndexedDbStorage.open("schema", { indexedDB });
	await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
	await storage.close(context);
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open("schema");
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	try {
		expect([...database.objectStoreNames]).toEqual([
			"conversations",
			"document_revisions",
			"documents",
			"entries",
			"meta",
			"record_ids",
			"submissions",
			"tasks",
		]);
		const tx = database.transaction(["conversations", "meta", "record_ids"], "readonly");
		const values = await Promise.all(
			["meta", "conversations", "record_ids"].map(
				(name) =>
					new Promise((resolve, reject) => {
						const request = tx.objectStore(name).getAll();
						request.onsuccess = () => resolve(request.result);
						request.onerror = () => reject(request.error);
					}),
			),
		);
		expect(values).toEqual([
			[{ key: "state", nextId: 2, nextSeq: 2 }],
			[{ id: 1, record: { id: 1 } }],
			[{ id: 1, recordType: "conversation" }],
		]);
	} finally {
		database.close();
	}
});

it("deletes a closed database so reopening creates fresh allocation counters", async () => {
	const options = { indexedDB: new IDBFactory() };
	const storage = await IndexedDbStorage.open("delete", options);
	expect(await storage.mintId<EntryId>()).toBe(2);
	await storage.close(context);
	await IndexedDbStorage.delete("delete", options);
	const fresh = await IndexedDbStorage.open("delete", options);
	try {
		expect(await fresh.mintId<EntryId>()).toBe(2);
	} finally {
		await fresh.close(context);
	}
});

for (const reopen of [false, true])
	registerStorageConformance({ describe, expect, it }, `IndexedDB ${reopen ? "reopened" : "open"}`, async (use) => {
		const indexedDB = new IDBFactory();
		let current = await IndexedDbStorage.open("storage", { indexedDB });
		let closed = false;
		const storage: Storage = new Proxy(current, {
			get(_target, property) {
				if (property === "close")
					return async () => {
						closed = true;
						await current.close(context);
					};
				if (property === "commit" && reopen && !closed)
					return async (...args: Parameters<Storage["commit"]>) => {
						try {
							return await current.commit(...args);
						} finally {
							await current.close(context);
							current = await IndexedDbStorage.open("storage", { indexedDB });
						}
					};
				const method = Reflect.get(current, property);
				return typeof method === "function" ? method.bind(current) : method;
			},
		});
		try {
			await use(storage);
		} finally {
			await current.close(context);
		}
	});

it("allocates unique IDs across clients, preserves counters after reopening and observes committed writes", async () => {
	const indexedDB = new IDBFactory(),
		options = { indexedDB };
	const one = await IndexedDbStorage.open("concurrent", options),
		two = await IndexedDbStorage.open("concurrent", options);
	try {
		const ids = await Promise.all(Array.from({ length: 40 }, (_, index) => (index % 2 ? one : two).mintId<EntryId>()));
		expect(new Set(ids).size).toBe(40);
		expect([...ids].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, index) => index + 2));
		await commitWrites(one, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
		expect(await two.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
	} finally {
		await one.close(context);
		await two.close(context);
	}
	const reopened = await IndexedDbStorage.open("concurrent", options);
	try {
		expect(await reopened.mintId<EntryId>()).toBe(42);
	} finally {
		await reopened.close(context);
	}
});

it("rolls back early writes and the sequence when a later document command fails", async () => {
	const storage = await IndexedDbStorage.open("rollback", { indexedDB: new IDBFactory() });
	try {
		const id = await storage.mintId<EntryId>(),
			absent = await storage.mintId<DocumentId>();
		await expect(
			commitWrites(
				storage,
				[
					{ type: "entry", value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "text" } },
					{ type: "document.retire", id: absent },
				],
				context,
			),
		).rejects.toThrow();
		expect(await storage.entry(id, context)).toBeUndefined();
		expect(await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context)).toBe(
			1,
		);
	} finally {
		await storage.close(context);
	}
});

it("returns a descending page without reading every fork ancestor", async () => {
	const storage = await IndexedDbStorage.open("paged-ancestry", { indexedDB: new IDBFactory() });
	try {
		let conversation = ROOT_CONVERSATION_ID;
		await commitWrites(storage, [{ type: "conversation", value: { id: conversation } }], context);
		for (let index = 0; index < 20; index++) {
			const at = await storage.mintId<EntryId>();
			await commitWrites(
				storage,
				[{ type: "entry", value: { id: at, conversationId: conversation, kind: "point" } }],
				context,
			);
			const next = await storage.mintId<import("../src/types.ts").ConversationId>();
			await commitWrites(
				storage,
				[{ type: "conversation", value: { id: next, parent: { conversationId: conversation, at } } }],
				context,
			);
			conversation = next;
		}
		const ids = await Promise.all(Array.from({ length: 3 }, () => storage.mintId<EntryId>()));
		await commitWrites(
			storage,
			ids.map((id) => ({ type: "entry", value: { id, conversationId: conversation, kind: "recent" } })),
			context,
		);
		const reads = vi.spyOn(IDBObjectStore.prototype, "get");
		try {
			const page = await storage.scanEntries({ conversationId: conversation }, 1, undefined, context);
			expect(page.items.map((entry) => entry.id)).toEqual([ids[2]]);
			expect(page.next).toEqual({ after: ids[2], order: "descending" });
			expect(reads.mock.calls).toHaveLength(1);
		} finally {
			reads.mockRestore();
		}
	} finally {
		await storage.close(context);
	}
});

it("returns an empty descending page when the cursor has already passed the minimum entry", async () => {
	const storage = await IndexedDbStorage.open("descending-empty-window", { indexedDB: new IDBFactory() });
	try {
		const first = await storage.mintId<EntryId>(),
			second = await storage.mintId<EntryId>();
		await commitWrites(
			storage,
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				...[first, second].map((id) => ({
					type: "entry" as const,
					value: { id, conversationId: ROOT_CONVERSATION_ID, kind: "message" },
				})),
			],
			context,
		);
		const page = await storage.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, 1, undefined, context);
		expect(page.items.map(({ id }) => id)).toEqual([second]);
		expect(page.next).toBeDefined();
		const exhausted = await storage.scanEntries(
			{ conversationId: ROOT_CONVERSATION_ID, minEntryId: second },
			1,
			page.next,
			context,
		);
		expect(exhausted).toEqual({ items: [] });
	} finally {
		await storage.close(context);
	}
});
