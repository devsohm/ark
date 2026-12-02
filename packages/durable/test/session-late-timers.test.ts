import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { type ConversationId, createSession, defineDoc, MemoryStorage, type SetTimer } from "../src/index.ts";

const Counter = defineDoc({
	kind: "late-timer-counter",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ value: 0 }),
	checkpointWhen: () => false,
});

test.each([
	{ timer: "retention", status: "closed" },
	{ timer: "retention", status: "failed" },
	{ timer: "persistence", status: "closed" },
	{ timer: "persistence", status: "failed" },
] as const)("a queued $timer callback cannot revive a $status session", async ({ timer, status }) => {
	const timers: { callback(): void; background: boolean; cancelled: boolean }[] = [];
	const setTimer: SetTimer = (callback, _delay, options) => {
		const pending = { callback, background: options.background, cancelled: false };
		timers.push(pending);
		return () => {
			pending.cancelled = true;
		};
	};
	const failure = new Error("Storage no longer accepts writes");
	class Storage extends MemoryStorage {
		failWrites = false;
		commits = 0;
		closes = 0;
		valueAtClose: unknown;
		conversationId: ConversationId | undefined;
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			this.commits++;
			if (this.failWrites) throw failure;
			return super.commit(...args);
		}
		override async close(...args: Parameters<MemoryStorage["close"]>) {
			this.closes++;
			if (this.conversationId !== undefined) {
				const record = await this.findDocument(
					{ kind: Counter.definition.kind, scope: { kind: "conversation", conversationId: this.conversationId } },
					"current",
					context,
				);
				if (!record) throw new Error("The saved counter is missing");
				this.valueAtClose = (await this.document(record.id, "current", context))?.value;
			}
			await super.close(...args);
		}
	}
	const storage = new Storage(),
		session = createSession(storage, { now: () => 1000, documentRetentionMs: 100, setTimer });
	try {
		const conversationId = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await tx.doc(Counter, conversation.id);
			return conversation.id;
		}, context);
		storage.conversationId = conversationId;
		await session.commit(
			async (tx) => {
				(await tx.doc(Counter, conversationId)).value = 7;
			},
			context,
			{ persistence: { kind: "deferred", withinMs: 100 } },
		);
		const pending = timers.find((entry) => entry.background === (timer === "retention"));
		if (!pending) throw new Error(`The ${timer} callback was not scheduled`);
		if (status === "failed") {
			storage.failWrites = true;
			await expect(session.close(context)).rejects.toBeInstanceOf(Error);
		} else await session.close(context);
		const end = await session.closed;
		expect(end).toEqual(status === "closed" ? { kind: "closed" } : { kind: "failed", error: failure });
		expect(pending.cancelled).toBe(true);
		expect(storage.valueAtClose).toEqual({ value: status === "closed" ? 7 : 0 });
		const commits = storage.commits;
		pending.callback();
		await setImmediate();
		expect(await session.closed).toEqual(end);
		expect(storage.commits).toBe(commits);
		expect(storage.closes).toBe(1);
		await expect(session.snapshot(Counter, conversationId, context)).rejects.toThrow();
	} finally {
		if (storage.failWrites) await expect(session.close(context)).rejects.toBe(failure);
		else await session.close(context);
	}
});
