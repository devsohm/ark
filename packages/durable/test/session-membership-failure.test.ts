import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { defineDoc, MemoryStorage } from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import type { Transaction } from "../src/session/transaction.ts";

const Counter = defineDoc({
	kind: "membership-failure-counter",
	version: 1,
	scope: "session",
	initial: () => ({ count: 1 }),
	checkpointWhen: () => false,
});

test.each(["sync", "async"] as const)(
	"a %s membership failure discards staged writes and leaves the session usable",
	async (mode) => {
		const failure = new Error("Membership resolution refused");
		class Session extends SessionImpl {
			refuse = false;
			protected override membershipKeys(_tx: Transaction): readonly string[] | Promise<readonly string[]> {
				if (!this.refuse) return [];
				if (mode === "sync") throw failure;
				return Promise.reject(failure);
			}
		}
		const storage = new MemoryStorage();
		const session = new Session(storage);
		try {
			const conversation = await session.commit(async (tx) => {
				await tx.doc(Counter);
				return tx.createConversation({ ownership: { kind: "ownerless" } });
			}, context);
			const listener = { advance: vi.fn(), end: vi.fn() };
			const observation = await session.observeDoc(Counter, listener, context);
			if (!observation) throw new Error("The saved counter must be observable");
			try {
				session.refuse = true;
				await expect(
					session.commit(async (tx) => {
						(await tx.doc(Counter)).count = 2;
						await tx.appendEntry(conversation.id, { kind: "rejected" });
					}, context),
				).rejects.toBe(failure);
				expect(await session.snapshot(Counter, context)).toEqual({ count: 1 });
				expect((await storage.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items).toEqual(
					[],
				);
				expect(listener.advance).not.toHaveBeenCalled();
				expect(listener.end).not.toHaveBeenCalled();
				expect(session.failure).toBeUndefined();
				session.refuse = false;
				await session.commit(async (tx) => {
					(await tx.doc(Counter)).count = 3;
					await tx.appendEntry(conversation.id, { kind: "accepted" });
				}, context);
				expect(await session.snapshot(Counter, context)).toEqual({ count: 3 });
				expect(
					(await storage.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items.map(
						(entry) => entry.kind,
					),
				).toEqual(["accepted"]);
				expect(listener.advance).toHaveBeenCalledTimes(1);
				expect(listener.advance.mock.calls[0]?.[0]).toMatchObject({ kind: "value", value: { count: 3 } });
			} finally {
				observation.detach();
			}
		} finally {
			await session.close(context);
		}
	},
);
