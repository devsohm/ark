import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import {
	ROOT_CONVERSATION_ID,
	MemoryStorage,
	SystemEntry,
	type ConversationId,
	type EntryId,
	type DocumentId,
} from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { readContextFrom } from "../src/agents/model-context.ts";

test("concurrent SQLite reads keep a fork's inherited head bounded to its parent's fork point", async () => {
	const storage = await openNodeSqliteStorage(":memory:");
	try {
		const child = await storage.mintId<ConversationId>(),
			entry = await storage.mintId<EntryId>(),
			marker = await storage.mintId<EntryId>();
		await commitWrites(
			storage,
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				{ type: "entry", value: { id: entry, conversationId: ROOT_CONVERSATION_ID, kind: "input" } },
				{ type: "entry", value: { id: marker, conversationId: ROOT_CONVERSATION_ID, kind: "checkpoint", head: entry } },
				{ type: "conversation", value: { id: child, parent: { conversationId: ROOT_CONVERSATION_ID, at: marker } } },
			],
			context,
		);
		const [head, inherited, record] = await Promise.all([
			storage.findLatestHeadMarker(child, undefined, context),
			storage.entry(child, entry, context),
			storage.conversation(child, context),
		]);
		expect(head).toMatchObject({ id: marker, head: entry });
		expect(inherited?.entry.id).toBe(entry);
		expect(record?.parent).toEqual({ conversationId: ROOT_CONVERSATION_ID, at: marker });
	} finally {
		await storage.close(context);
	}
});

test("SQLite detects a duplicated document even when its auxiliary ID index is incomplete", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-id-index-")),
		file = join(directory, "session.sqlite");
	let storage = await openNodeSqliteStorage(file);
	try {
		const id = await storage.mintId<DocumentId>(),
			record = { id, kind: "settings", scope: { kind: "session" as const } };
		const seq = await commitWrites(
			storage,
			[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 1 } } }],
			context,
		);
		await storage.close(context);
		const db = await openNodeSqliteDatabase(file);
		try {
			await db.run("DELETE FROM record_ids WHERE id = ?", id);
		} finally {
			await db.close();
		}
		storage = await openNodeSqliteStorage(file);
		const adopt = vi.fn();
		expect(
			await storage.commit(
				[[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 2 } } }]],
				adopt,
				context,
			),
		).toMatchObject({ kind: "refused", stored: 0, refused: new Error(`Document ${id} already exists`) });
		expect(adopt).not.toHaveBeenCalled();
		expect((await storage.document(id, "current", context))?.value).toEqual({ count: 1 });
		expect(await commitWrites(storage, [], context)).toBe(seq + 1);
	} finally {
		await storage.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test("an empty system entry suppresses an invented baseline and leaves user input intact", async () => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		await session.commit(async (tx) => {
			await tx.appendEntry(conversation.id, { kind: SystemEntry.kind });
			await tx.appendEntry(conversation.id, {
				kind: "input",
				model: [{ role: "user", content: "real input", timestamp: 1 }],
			});
		}, context);
		const result = await readContextFrom(session, storage, conversation.id, context, undefined, undefined);
		expect(result.range?.baseline).toBeNull();
		expect(result.view.messages).toEqual([{ role: "user", content: "real input", timestamp: 1 }]);
	} finally {
		await session.close(context);
	}
});
