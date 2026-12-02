import { expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { MemoryStorage, ROOT_CONVERSATION_ID, type SubmissionId, type DocumentId } from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { deriveContext, readContextFrom } from "../src/agents/model-context.ts";
import { InboxDoc, removeInboxItem } from "../src/conversations/inbox.ts";
import { defineDoc, documentCreate } from "../src/documents.ts";

test("an absent context boundary returns an empty view without scanning storage", async () => {
	const storage = new MemoryStorage(),
		scan = vi.spyOn(storage, "scanEntries");
	try {
		expect(await deriveContext(storage, ROOT_CONVERSATION_ID, undefined, context)).toEqual({
			head: undefined,
			entries: [],
			contributions: [],
			messages: [],
		});
		expect(scan).not.toHaveBeenCalled();
	} finally {
		await storage.close(context);
	}
});

test("a context read is pinned to its boundary when another commit appends during the scan", async () => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const first = await session.commit(
			(tx) =>
				tx.appendEntry(conversation.id, { kind: "input", model: [{ role: "user", content: "first", timestamp: 1 }] }),
			context,
		);
		const scan = storage.scanEntries.bind(storage);
		vi.spyOn(storage, "scanEntries").mockImplementationOnce(async (...args) => {
			const page = await scan(...args);
			await session.commit(
				(tx) =>
					tx.appendEntry(conversation.id, {
						kind: "input",
						model: [{ role: "user", content: "second", timestamp: 2 }],
					}),
				context,
			);
			return page;
		});
		const initial = await readContextFrom(session, storage, conversation.id, context, undefined, undefined);
		expect(initial.view.messages.map((message) => message.content)).toEqual(["first"]);
		expect(initial.range?.bounds.tail).toBe(first.id);
		expect(initial.range?.current).toBe(false);
		const refreshed = await readContextFrom(session, storage, conversation.id, context, undefined, initial.range);
		expect(refreshed.view.messages.map((message) => message.content)).toEqual(["first", "second"]);
		expect(refreshed.range?.current).toBe(true);
	} finally {
		vi.restoreAllMocks();
		await session.close(context);
	}
});

test("a head marker retains its baseline and following user contributions", async () => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		await session.commit(async (tx) => {
			await tx.appendEntry(conversation.id, {
				kind: "checkpoint",
				head: "self",
				model: [{ role: "system", content: "baseline", timestamp: 1 }],
			});
			await tx.appendEntry(conversation.id, {
				kind: "input",
				model: [{ role: "user", content: "tail", timestamp: 2 }],
			});
		}, context);
		const read = await readContextFrom(session, storage, conversation.id, context, undefined, undefined);
		expect(read.view.messages.map((message) => message.content)).toEqual(["baseline", "tail"]);
		expect(read.view.entries.map((entry) => entry.kind)).toEqual(["checkpoint", "input"]);
	} finally {
		await session.close(context);
	}
});

test("removing an already absent inbox item leaves the queue unchanged", async () => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const absent = await storage.mintId<SubmissionId>();
		await session.commit(async (tx) => {
			await removeInboxItem(tx, conversation.id, absent);
			await removeInboxItem(tx, conversation.id, absent);
		}, context);
		expect(await session.snapshot(InboxDoc, conversation.id, context)).toEqual({ items: [] });
	} finally {
		await session.close(context);
	}
});

test("a document record cannot attach session-only semantics to a conversation address", async () => {
	const storage = new MemoryStorage();
	try {
		const id = await storage.mintId<DocumentId>();
		const { definition } = defineDoc({
			kind: "session-only",
			scope: "session",
			version: 1,
			initial: () => ({ count: 0 }),
			checkpointWhen: () => false,
		});
		expect(() =>
			documentCreate(
				definition,
				{ kind: definition.kind, scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } },
				id,
			),
		).toThrow("Conversation document requires conversation semantics");
	} finally {
		await storage.close(context);
	}
});
