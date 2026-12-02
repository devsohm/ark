import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openStore, sqliteBackend } from "@ark/core/store";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { StoreStorage } from "../src/storage/store/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import {
	ROOT_CONVERSATION_ID,
	type ConversationId,
	type EntryId,
	type DocumentId,
	type StorageWrite,
} from "../src/types.ts";

test.each(["conversation", "entry"] as const)(
	"a duplicate %s ID in one Store batch refuses the entire batch",
	async (kind) => {
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
			storage = await StoreStorage.open(store, "duplicate-ids", context);
		try {
			await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
			const write: StorageWrite =
				kind === "conversation"
					? { type: "conversation", value: { id: await storage.mintId<ConversationId>() } }
					: {
							type: "entry",
							value: { id: await storage.mintId<EntryId>(), conversationId: ROOT_CONVERSATION_ID, kind: "note" },
						};
			const id = write.value.id;
			const receipts: number[] = [];
			expect(await storage.commit([[write, write]], (_index, seq) => receipts.push(seq), context)).toMatchObject({
				kind: "refused",
				stored: 0,
				refused: { message: `ID ${id} is written more than once` },
			});
			expect(receipts).toEqual([]);
			if (write.type === "conversation") expect(await storage.conversation(write.value.id, context)).toBeUndefined();
			else expect(await storage.entry(write.value.id, context)).toBeUndefined();
			expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
		} finally {
			await storage.close(context);
			await store.close(context);
		}
	},
);

test("two document creations for one address in a Store batch cannot publish either incarnation", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		storage = await StoreStorage.open(store, "duplicate-addresses", context);
	try {
		const first = await storage.mintId<DocumentId>(),
			second = await storage.mintId<DocumentId>();
		const writes: StorageWrite[] = [first, second].map((id) => ({
			type: "document.create",
			record: { id, kind: "one-address", scope: { kind: "session" } },
			content: { kind: "base", version: 1, value: { count: 1 } },
		}));
		const receipts: number[] = [];
		expect(await storage.commit([writes], (_index, seq) => receipts.push(seq), context)).toMatchObject({
			kind: "refused",
			stored: 0,
			refused: { message: "Document address already has a current incarnation" },
		});
		expect(receipts).toEqual([]);
		expect(await storage.document(first, "current", context)).toBeUndefined();
		expect(await storage.document(second, "current", context)).toBeUndefined();
	} finally {
		await storage.close(context);
		await store.close(context);
	}
});

test("a shared Store refuses another owner's document ID without publishing the surrounding batch", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		first = await StoreStorage.open(store, "first-owner", context),
		second = await StoreStorage.open(store, "second-owner", context);
	try {
		const id = await first.mintId<DocumentId>();
		await commitWrites(
			first,
			[
				{
					type: "document.create",
					record: { id, kind: "settings", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { count: 1 } },
				},
			],
			context,
		);
		const received: number[] = [];
		expect(
			await second.commit(
				[
					[
						{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
						{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 99 } } },
					],
				],
				(index) => received.push(index),
				context,
			),
		).toMatchObject({ kind: "refused", stored: 0, refused: { message: `Unknown document: ${id}` } });
		expect(received).toEqual([]);
		expect(await second.conversation(ROOT_CONVERSATION_ID, context)).toBeUndefined();
		expect(await second.document(id, "current", context)).toBeUndefined();
		expect(await first.document(id, "current", context)).toMatchObject({ value: { count: 1 } });
	} finally {
		await second.close(context);
		await first.close(context);
		await store.close(context);
	}
});
