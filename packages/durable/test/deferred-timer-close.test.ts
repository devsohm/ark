import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createSession, defineDoc, MemoryStorage, type DocumentId, type Session } from "../src/index.ts";

const Counter = defineDoc({
	kind: "timer-close-counter",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});

test("closing from the timer factory stores deferred progress and ignores a late timer callback", async () => {
	class Storage extends MemoryStorage {
		closes = 0;
		commits = 0;
		documentId: DocumentId | undefined;
		valueAtClose: unknown;
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			this.commits++;
			return super.commit(...args);
		}
		override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
			this.closes++;
			if (this.documentId !== undefined)
				this.valueAtClose = (await this.document(this.documentId, "current", ctx))?.value;
			await super.close(ctx);
		}
	}
	const storage = new Storage();
	let closing: Promise<void> | undefined;
	let fire: (() => void) | undefined;
	let now = 1000;
	const session: Session = createSession(storage, {
		now: () => now,
		setTimer(callback, _delay, { background }) {
			if (!background) {
				fire = callback;
				closing = session.close(context);
			}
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
		if (!record) throw new Error("The counter was not stored");
		storage.documentId = record.id;
		await session.commit(
			async (tx) => {
				(await tx.doc(Counter, conversationId)).count = 5;
			},
			context,
			{ persistence: { kind: "deferred", withinMs: 25 } },
		);
		if (!closing || !fire) throw new Error("The deferred write did not request its timer");
		await closing;
		expect(await session.closed).toEqual({ kind: "closed" });
		expect(storage.valueAtClose).toEqual({ count: 5 });
		expect(storage.closes).toBe(1);
		const committed = storage.commits;
		now += 25;
		fire();
		await setImmediate();
		expect(storage.commits).toBe(committed);
		expect(storage.closes).toBe(1);
		await expect(session.snapshot(Counter, conversationId, context)).rejects.toThrow("Session is closed");
	} finally {
		await session.close(context);
	}
});
