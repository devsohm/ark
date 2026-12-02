import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createSession, defineDoc, MemoryStorage, type CommitResult, type DocumentId } from "../src/index.ts";

const Counter = defineDoc({
	kind: "timer-failure-counter",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});

test.each(["refused", "rejected"] as const)(
	"a deferred timer whose write is %s fails the session and closes its backend once",
	async (mode) => {
		const failure = new Error("Persistence timer could not store progress");
		class Storage extends MemoryStorage {
			armed = false;
			closes = 0;
			documentId: DocumentId | undefined;
			valueAtClose: unknown;
			override async commit(...args: Parameters<MemoryStorage["commit"]>): Promise<CommitResult> {
				if (!this.armed) return super.commit(...args);
				if (mode === "rejected") throw failure;
				return { kind: "refused", stored: 0, refused: failure };
			}
			override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
				this.closes++;
				if (this.documentId !== undefined)
					this.valueAtClose = (await this.document(this.documentId, "current", ctx))?.value;
				await super.close(ctx);
			}
		}
		const storage = new Storage();
		const timers: { callback(): void; background: boolean }[] = [];
		let now = 1000;
		const session = createSession(storage, {
			now: () => now,
			setTimer(callback, _delay, { background }) {
				timers.push({ callback, background });
				return () => {};
			},
		});
		try {
			const conversationId = await session.commit(async (tx) => {
				const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
				await tx.doc(Counter, conversation.id);
				return conversation.id;
			}, context);
			const record = await storage.findDocument(
				{ kind: Counter.definition.kind, scope: { kind: "conversation", conversationId } },
				"current",
				context,
			);
			if (!record) throw new Error("The initial counter was not stored");
			storage.documentId = record.id;
			await session.commit(
				async (tx) => {
					(await tx.doc(Counter, conversationId)).count = 7;
				},
				context,
				{ persistence: { kind: "deferred", withinMs: 25 } },
			);
			expect(await session.snapshot(Counter, conversationId, context)).toEqual({ count: 7 });
			expect((await storage.document(record.id, "current", context))?.value).toEqual({ count: 0 });
			const timer = timers.find(({ background }) => !background);
			if (!timer) throw new Error("The persistence timer was not armed");
			storage.armed = true;
			now += 25;
			timer.callback();
			expect(await session.closed).toEqual({ kind: "failed", error: failure });
			expect(storage.valueAtClose).toEqual({ count: 0 });
			expect(storage.closes).toBe(1);
			await expect(session.snapshot(Counter, conversationId, context)).rejects.toMatchObject({
				name: "SessionFailed",
				cause: failure,
			});
		} finally {
			await session.close(context);
		}
	},
);
