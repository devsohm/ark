import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { IndexedDbStorage } from "../src/storage/indexeddb.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { ROOT_CONVERSATION_ID, type ConversationId, type DocumentId } from "../src/types.ts";

afterEach(() => vi.unstubAllGlobals());

async function editDatabase(factory: IDBFactory, name: string, change: (transaction: IDBTransaction) => void) {
	const request = factory.open(name);
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		request.addEventListener("success", () => resolve(request.result), { once: true });
		request.addEventListener("error", () => reject(request.error), { once: true });
	});
	try {
		const transaction = database.transaction(["record_ids", "document_revisions"], "readwrite");
		const done = new Promise<void>((resolve, reject) => {
			transaction.addEventListener("complete", () => resolve(), { once: true });
			transaction.addEventListener("abort", () => reject(transaction.error), { once: true });
		});
		change(transaction);
		await done;
	} finally {
		database.close();
	}
}

test.each(["missing base", "version mismatch", "missing ownership index"] as const)(
	"persisted document integrity rejects $scenario without overwriting its record",
	async (scenario) => {
		vi.stubGlobal("IDBKeyRange", IDBKeyRange);
		const factory = new IDBFactory(),
			storage = await IndexedDbStorage.open(scenario, { indexedDB: factory }),
			id = await storage.mintId<DocumentId>();
		const record = { id, kind: "settings", scope: { kind: "session" } } as const;
		try {
			await commitWrites(
				storage,
				[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 1 } } }],
				context,
			);
			await editDatabase(factory, scenario, (transaction) => {
				if (scenario === "missing base") transaction.objectStore("document_revisions").clear();
				else if (scenario === "version mismatch")
					transaction.objectStore("document_revisions").put({
						documentId: id,
						seq: 2,
						kind: "delta",
						version: 2,
						content: [["s", ["count"], 2]],
					});
				else transaction.objectStore("record_ids").delete(id);
			});
			const receive = vi.fn();
			if (scenario === "missing ownership index") {
				expect(
					await storage.commit(
						[[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 9 } } }]],
						receive,
						context,
					),
				).toMatchObject({ kind: "refused", stored: 0, refused: { message: `Document ${id} already exists` } });
				expect(await storage.document(id, "current", context)).toMatchObject({ value: { count: 1 } });
			} else {
				await expect(storage.document(id, "current", context)).rejects.toThrow(
					scenario === "missing base" ? "missing a required base" : "version boundary without a base",
				);
				if (scenario === "missing base")
					expect(
						await storage.commit(
							[[{ type: "document.change", id, content: { kind: "delta", version: 1, ops: [] } }]],
							receive,
							context,
						),
					).toMatchObject({ kind: "refused", stored: 0, refused: { message: `Document ${id} delta has no base` } });
				await commitWrites(
					storage,
					[{ type: "document.change", id, content: { kind: "base", version: 2, value: { count: 3 } } }],
					context,
				);
				expect(await storage.document(id, "current", context)).toMatchObject({ value: { count: 3 }, version: 2 });
			}
			expect(receive).not.toHaveBeenCalled();
			expect(await storage.findDocument(record, "current", context)).toMatchObject({ ...record, createdAt: 1 });
		} finally {
			await storage.close(context);
			await IndexedDbStorage.delete(scenario, { indexedDB: factory });
		}
	},
);

test("entry and head-marker reads reject malformed arguments and unknown conversations", async () => {
	vi.stubGlobal("IDBKeyRange", IDBKeyRange);
	const factory = new IDBFactory(),
		storage = await IndexedDbStorage.open("invalid-entry-read", { indexedDB: factory });
	try {
		await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
		await expect(Reflect.apply(storage.entry, storage, [ROOT_CONVERSATION_ID, context, context])).rejects.toThrow(
			"requires an entry ID",
		);
		const missing = await storage.mintId<ConversationId>();
		await expect(storage.findLatestHeadMarker(missing, undefined, context)).rejects.toThrow("Unknown conversation");
		expect(await storage.findLatestHeadMarker(ROOT_CONVERSATION_ID, undefined, context)).toBeUndefined();
	} finally {
		await storage.close(context);
		await IndexedDbStorage.delete("invalid-entry-read", { indexedDB: factory });
	}
});
