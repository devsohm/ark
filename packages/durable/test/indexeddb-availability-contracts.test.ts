import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { IndexedDbStorage } from "../src/storage/indexeddb.ts";
import {
	ROOT_CONVERSATION_ID,
	type ConversationId,
	type DocumentId,
	type StorageWrite,
	type TaskId,
} from "../src/types.ts";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

test.each(["request", "cursor"] as const)(
	"an aborted browser %s rejects the read and releases the transaction",
	async (operation) => {
		vi.stubGlobal("IDBKeyRange", IDBKeyRange);
		const factory = new IDBFactory(),
			storage = await IndexedDbStorage.open(`aborted-${operation}`, { indexedDB: factory });
		try {
			if (operation === "request") {
				const get = IDBObjectStore.prototype.get;
				vi.spyOn(IDBObjectStore.prototype, "get").mockImplementationOnce(function (this: IDBObjectStore, key) {
					const pending = get.call(this, key);
					this.transaction.abort();
					return pending;
				});
				await expect(storage.mintId()).rejects.toMatchObject({ name: "AbortError" });
			} else {
				const cursor = IDBObjectStore.prototype.openCursor;
				vi.spyOn(IDBObjectStore.prototype, "openCursor").mockImplementationOnce(function (
					this: IDBObjectStore,
					...args
				) {
					const pending = cursor.apply(this, args);
					this.transaction.abort();
					return pending;
				});
				await expect(storage.scanConversations({}, 10, undefined, context)).rejects.toMatchObject({
					name: "AbortError",
				});
			}
			vi.restoreAllMocks();
			expect(await storage.mintId()).toBe(2);
			expect(await storage.scanConversations({}, 10, undefined, context)).toEqual({ items: [] });
		} finally {
			await storage.close(context);
			await IndexedDbStorage.delete(`aborted-${operation}`, { indexedDB: factory });
		}
	},
);

test("opening a database with an unsupported newer version reports the browser error", async () => {
	const factory = new IDBFactory(),
		request = factory.open("newer-version", 2);
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		request.addEventListener("success", () => resolve(request.result), { once: true });
		request.addEventListener("error", () => reject(request.error), { once: true });
	});
	database.close();
	await expect(IndexedDbStorage.open("newer-version", { indexedDB: factory })).rejects.toMatchObject({
		name: "VersionError",
	});
	await IndexedDbStorage.delete("newer-version", { indexedDB: factory });
});

test.each(["request", "cursor"] as const)(
	"an aborted browser %s without error metadata releases its transaction",
	async (operation) => {
		vi.stubGlobal("IDBKeyRange", IDBKeyRange);
		const factory = new IDBFactory(),
			name = `missing-error-${operation}`,
			storage = await IndexedDbStorage.open(name, { indexedDB: factory });
		const withoutError = <T>(request: IDBRequest<T>): IDBRequest<T> =>
			new Proxy(request, {
				get(target, key) {
					if (key === "error") return null;
					const value = Reflect.get(target, key, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
		try {
			if (operation === "request") {
				const get = IDBObjectStore.prototype.get;
				vi.spyOn(IDBObjectStore.prototype, "get").mockImplementationOnce(function (this: IDBObjectStore, key) {
					const request = get.call(this, key);
					this.transaction.abort();
					return withoutError(request);
				});
				await expect(storage.mintId()).rejects.toThrow("IndexedDB request failed");
			} else {
				const cursor = IDBObjectStore.prototype.openCursor;
				vi.spyOn(IDBObjectStore.prototype, "openCursor").mockImplementationOnce(function (
					this: IDBObjectStore,
					...args
				) {
					const request = cursor.apply(this, args);
					this.transaction.abort();
					return withoutError(request);
				});
				await expect(storage.scanConversations({}, 10, undefined, context)).rejects.toThrow("IndexedDB cursor failed");
			}
			vi.restoreAllMocks();
			expect(await storage.mintId()).toBe(2);
			expect(await storage.scanConversations({}, 10, undefined, context)).toEqual({ items: [] });
		} finally {
			await storage.close(context);
			await IndexedDbStorage.delete(name, { indexedDB: factory });
		}
		expect(await factory.databases()).toEqual([]);
	},
);

test.each(["duplicate conversation", "cross-record claim", "unreadable fork"] as const)(
	"a batch with an %s preserves its accepted prefix and publishes no refused writes",
	async (failure) => {
		vi.stubGlobal("IDBKeyRange", IDBKeyRange);
		const factory = new IDBFactory(),
			storage = await IndexedDbStorage.open("refused-batch", { indexedDB: factory });
		try {
			const conversationId = await storage.mintId<ConversationId>(),
				taskId = await storage.mintId<TaskId<null>>(),
				documentId = await storage.mintId<DocumentId>();
			const conversation: StorageWrite = { type: "conversation", value: { id: conversationId } };
			let writes: StorageWrite[];
			if (failure === "duplicate conversation") writes = [conversation, conversation];
			else if (failure === "cross-record claim") {
				const task: Extract<StorageWrite, { type: "task" }> = {
					type: "task",
					value: {
						id: taskId,
						conversationId: ROOT_CONVERSATION_ID,
						kind: "job",
						version: 1,
						input: null,
						background: false,
						abortRequested: false,
						state: { status: "pending", checkpoint: { phase: "run" } },
					},
				};
				Reflect.set(task.value, "id", conversationId);
				writes = [conversation, task];
			} else
				writes = [
					{
						type: "document.copy",
						record: { id: documentId, kind: "settings", scope: { kind: "session" } },
						source: { id: await storage.mintId<DocumentId>(), at: "current" },
					},
				];
			const received: number[] = [];
			const outcome = await storage.commit(
				[[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], writes],
				(index) => {
					received.push(index);
				},
				context,
			);
			expect(outcome).toEqual({ kind: "refused", stored: 1, refused: expect.any(Error) });
			expect(received).toEqual([0]);
			expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
			expect(await storage.conversation(conversationId, context)).toBeUndefined();
			expect(await storage.document(documentId, "current", context)).toBeUndefined();
		} finally {
			await storage.close(context);
			await IndexedDbStorage.delete("refused-batch", { indexedDB: factory });
		}
	},
);

test("IndexedDB operations explain when the host does not provide browser storage", async () => {
	vi.stubGlobal("indexedDB", undefined);
	await expect(IndexedDbStorage.open("unavailable")).rejects.toThrow("IndexedDB is not available");
	await expect(IndexedDbStorage.delete("unavailable")).rejects.toThrow("IndexedDB is not available");
});

test("a refused input with cyclic error causes retains only the committed batch prefix", async () => {
	const factory = new IDBFactory(),
		storage = await IndexedDbStorage.open("cyclic-input-error", { indexedDB: factory }),
		id = await storage.mintId<ConversationId>(),
		failure = new Error("The input record cannot be read"),
		wrapper = new Error("Input cause", { cause: failure });
	Object.defineProperty(failure, "cause", { value: wrapper });
	const received: number[] = [];
	try {
		const outcome = await storage.commit(
			[
				[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }],
				[
					{
						type: "conversation",
						value: {
							get id(): ConversationId {
								throw failure;
							},
						},
					},
				],
				[{ type: "conversation", value: { id } }],
			],
			(index) => received.push(index),
			context,
		);
		expect(outcome).toEqual({ kind: "refused", stored: 1, refused: failure });
		expect(received).toEqual([0]);
		expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
		expect(await storage.conversation(id, context)).toBeUndefined();
		expect(await storage.commit([[{ type: "conversation", value: { id } }]], () => {}, context)).toEqual({
			kind: "stored",
			stored: 1,
		});
		expect(await storage.conversation(id, context)).toEqual({ id });
	} finally {
		await storage.close(context);
		await IndexedDbStorage.delete("cyclic-input-error", { indexedDB: factory });
	}
});

test("the default browser factory opens, allocates and deletes a database without explicit options", async () => {
	const factory = new IDBFactory();
	vi.stubGlobal("indexedDB", factory);
	const storage = await IndexedDbStorage.open("browser-default");
	try {
		expect(await storage.mintId()).toBe(2);
	} finally {
		await storage.close(context);
		await IndexedDbStorage.delete("browser-default");
	}
	expect(await factory.databases()).toEqual([]);
});

async function removeMetadata(factory: IDBFactory, name: string) {
	const request = factory.open(name);
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		request.addEventListener("success", () => resolve(request.result), { once: true });
		request.addEventListener("error", () => reject(request.error), { once: true });
	});
	try {
		const transaction = database.transaction("meta", "readwrite");
		const completed = new Promise<void>((resolve, reject) => {
			transaction.addEventListener("complete", () => resolve(), { once: true });
			transaction.addEventListener("abort", () => reject(transaction.error), { once: true });
		});
		transaction.objectStore("meta").delete("state");
		await completed;
	} finally {
		database.close();
	}
}

test.each(["open", "mint", "commit"] as const)(
	"missing persisted metadata fails %s and releases the database for deletion",
	async (operation) => {
		const factory = new IDBFactory(),
			name = `missing-meta-${operation}`;
		const storage = await IndexedDbStorage.open(name, { indexedDB: factory });
		try {
			await removeMetadata(factory, name);
			if (operation === "open") {
				await storage.close(context);
				await expect(IndexedDbStorage.open(name, { indexedDB: factory })).rejects.toThrow("metadata is missing");
			} else if (operation === "mint") {
				await expect(storage.mintId()).rejects.toThrow("metadata is missing");
			} else {
				const receive = vi.fn();
				await expect(
					storage.commit([[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }]], receive, context),
				).rejects.toThrow("metadata is missing");
				expect(receive).not.toHaveBeenCalled();
			}
		} finally {
			await storage.close(context);
			await IndexedDbStorage.delete(name, { indexedDB: factory });
		}
		expect(await factory.databases()).toEqual([]);
	},
);
