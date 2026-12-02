import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createSession, defineDoc, MemoryStorage, type ConversationId } from "../src/index.ts";

const Counter = defineDoc({
	kind: "queued-counter",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});

test("an admitted deferred change stays unpublished when an earlier storage commit fails", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		prepared = Promise.withResolvers<void>(),
		failure = new Error("The earlier commit was refused");
	class Storage extends MemoryStorage {
		armed = false;
		conversationId: ConversationId | undefined;
		lastValue: unknown;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			if (!this.armed) return super.commit(...args);
			this.armed = false;
			entered.resolve();
			await release.promise;
			return { kind: "refused", stored: 0, refused: failure };
		}
		override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
			if (this.conversationId !== undefined) {
				const record = await this.findDocument(
					{ kind: Counter.definition.kind, scope: { kind: "conversation", conversationId: this.conversationId } },
					"current",
					ctx,
				);
				if (!record) throw new Error("The stored counter vanished");
				this.lastValue = (await this.document(record.id, "current", ctx))?.value;
			}
			await super.close(ctx);
		}
	}
	const storage = new Storage(),
		session = createSession(storage),
		seen: number[] = [];
	const id = await session.commit(async (tx) => {
		const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
		await tx.doc(Counter, conversation.id);
		return conversation.id;
	}, context);
	storage.conversationId = id;
	const observation = await session.observeDoc(
		Counter,
		id,
		{
			advance(frame) {
				if (frame.kind === "value") seen.push(frame.value.count);
			},
			end() {},
		},
		context,
	);
	storage.armed = true;
	const first = session.commit((tx) => tx.appendEntry(id, { kind: "pending" }), context);
	let deferred: Promise<void> | undefined;
	try {
		await entered.promise;
		deferred = session.commit(
			async (tx) => {
				(await tx.doc(Counter, id)).count = 7;
				prepared.resolve();
			},
			context,
			{ persistence: { kind: "deferred", withinMs: Infinity } },
		);
		const outcomes = Promise.allSettled([first, deferred]);
		await prepared.promise;
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(seen).toEqual([]);
		release.resolve();
		const results = await outcomes;
		expect(results).toMatchObject([
			{ status: "rejected", reason: failure },
			{ status: "rejected", reason: { name: "SessionFailed", cause: failure } },
		]);
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		expect(seen).toEqual([]);
		expect(storage.lastValue).toEqual({ count: 0 });
	} finally {
		release.resolve();
		await Promise.allSettled([first, deferred]);
		observation?.detach();
		await session.close(context);
	}
});
