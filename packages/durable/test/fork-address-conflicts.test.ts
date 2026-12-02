import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { describe, expect, test } from "vitest";
import { createSession, defineDoc, defineDocFamily, MemoryStorage } from "../src/index.ts";
import { prepareForkDocumentCopies } from "../src/session/forks.ts";
import type { ConversationId, EntryId } from "../src/types.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

const historical = {
	kind: "account-status",
	version: 1,
	scope: "conversation" as const,
	history: "rewindable" as const,
	fork: "asOf" as const,
	initial: () => ({ balance: 10 }),
	checkpointWhen: () => false,
};
const latest = { ...historical, history: "latest" as const, fork: "current" as const };
const Old = defineDoc(historical);
const New = defineDoc(latest);
const OldAccount = defineDocFamily({ ...historical, family: true, initial: (balance: number) => ({ balance }) });
const NewAccount = defineDocFamily({ ...latest, family: true, initial: (balance: number) => ({ balance }) });

describe.each([
	{ name: "memory", open: async () => new MemoryStorage() },
	{ name: "SQLite", open: () => openNodeSqliteStorage(":memory:") },
])("$name fork address conflicts", ({ open }) => {
	test.each([false, true])("conflicting incarnations reject the entire fork; keyed=%s", async (keyed) => {
		const session = createSession(await open());
		try {
			const parent = await session.commit((tx) => tx.createConversation({ ownership: { kind: "ownerless" } }), context);
			const anchor = await session.commit(async (tx) => {
				const account = keyed ? await tx.doc(OldAccount, parent.id, "savings", 10) : await tx.doc(Old, parent.id);
				account.balance = 25;
				return tx.appendEntry(parent.id, { kind: "monthly-statement" });
			}, context);
			await session.commit(
				(tx) => (keyed ? tx.retireDoc(OldAccount, parent.id, "savings") : tx.retireDoc(Old, parent.id)),
				context,
			);
			await session.commit(async (tx) => {
				const account = keyed ? await tx.doc(NewAccount, parent.id, "savings", 10) : await tx.doc(New, parent.id);
				account.balance = 70;
			}, context);
			const before = (await session.commit((tx) => tx.scanConversations({}, 10), context)).items;
			await expect(
				session.commit(async (tx) => {
					await tx.createConversation({ ownership: { kind: "ownerless" } });
					await tx.forkConversation(parent.id, anchor.id, { ownership: { kind: "ownerless" } });
				}, context),
			).rejects.toThrow(`Fork selects multiple source documents for account-status${keyed ? "/savings" : ""}`);
			expect((await session.commit((tx) => tx.scanConversations({}, 10), context)).items).toEqual(before);
			expect(
				keyed
					? await session.snapshot(NewAccount, parent.id, "savings", context)
					: await session.snapshot(New, parent.id, context),
			).toEqual({ balance: 70 });
			const child = await session.commit((tx) => tx.createConversation({ ownership: { kind: "ownerless" } }), context);
			expect((await session.commit((tx) => tx.scanConversations({}, 10), context)).items).toEqual([...before, child]);
		} finally {
			await session.close(context);
		}
	});
});

test("copy preparation refuses a missing fork anchor before creating documents", async () => {
	const storage = new MemoryStorage(),
		session = createSession(storage);
	try {
		const parent = await session.commit((tx) => tx.createConversation({ ownership: { kind: "ownerless" } }), context),
			child = await storage.mintId<ConversationId>(),
			at = await storage.mintId<EntryId>();
		await expect(prepareForkDocumentCopies(storage, parent.id, at, child, context)).rejects.toThrow("is not visible");
		expect(
			(
				await storage.scanDocuments(
					{ scope: { kind: "conversation", conversationId: parent.id }, at: "current" },
					10,
					undefined,
					context,
				)
			).items,
		).toEqual([]);
	} finally {
		await session.close(context);
	}
});
