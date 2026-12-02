import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { ConversationViews } from "../src/conversations/views.ts";
import { SessionImpl } from "../src/session/session.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import type { Storage } from "../src/types.ts";

test.each(["watch", "observe"] as const)(
	"a conversation %s cancelled after attachment preserves its reason and permits a new reader",
	async (method) => {
		const controller = new AbortController();
		const reason = new Error("The view closed before attachment returned");
		class Session extends SessionImpl {
			cancelRead = false;
			override async readOnLine<Value>(read: (storage: Storage) => Promise<Value>): Promise<Value> {
				const result = await super.readOnLine(read);
				if (this.cancelRead) {
					this.cancelRead = false;
					controller.abort(reason);
				}
				return result;
			}
		}
		const session = new Session(new MemoryStorage());
		const views = new ConversationViews(session);
		const listener = { advance: vi.fn(), end: vi.fn() };
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			session.cancelRead = true;
			const invocation = withAbortSignal(controller.signal, context);
			const cancelled =
				method === "watch"
					? views.watch(conversation.id, invocation)
					: views.observe(conversation.id, listener, invocation);
			await expect(cancelled).rejects.toBe(reason);
			const next = await views.watch(conversation.id, context);
			next.start(async () => {});
			try {
				const entry = await session.commit(
					(tx) => tx.appendEntry(conversation.id, { kind: "after-cancellation" }),
					context,
				);
				await vi.waitFor(() => expect(next.value.entries).toEqual([entry]));
				expect(listener.advance).not.toHaveBeenCalled();
			} finally {
				await next.stop();
			}
		} finally {
			await session.close(context);
		}
		expect(listener.end).not.toHaveBeenCalled();
	},
);
