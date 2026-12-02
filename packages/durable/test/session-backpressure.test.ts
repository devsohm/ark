import { BACKGROUND_CONTEXT as context, type Context } from "@ark/core/context";
import { expect, test } from "vitest";
import { MemoryStorage, type ConversationId } from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";

test("job cleanup runs immediately while idle and after successful or rejected mutation callbacks", async () => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	const seen: string[] = [];
	try {
		session.onJobEnd(() => seen.push("idle"));
		expect(seen).toEqual(["idle"]);
		const conversation = await session.commit(async (tx) => {
			session.onJobEnd(() => seen.push("committed"));
			expect(seen).toEqual(["idle"]);
			return tx.createConversation({ ownership: { kind: "ownerless" } });
		}, context);
		expect(seen).toEqual(["idle", "committed"]);
		const failure = new Error("The mutation callback failed");
		await expect(
			session.commit(async () => {
				session.onJobEnd(() => seen.push("rejected"));
				throw failure;
			}, context),
		).rejects.toBe(failure);
		expect(seen).toEqual(["idle", "committed", "rejected"]);
		session.onJobEnd(() => seen.push("idle again"));
		expect(seen).toEqual(["idle", "committed", "rejected", "idle again"]);
		expect(await storage.conversation(conversation.id, context)).toEqual(conversation);
	} finally {
		await session.close(context);
	}
});

test("unsettled mutations apply backpressure and continue in storage order after the first acknowledgement", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	class DelayedStorage extends MemoryStorage {
		pause = false;
		override async commit(
			batches: Parameters<MemoryStorage["commit"]>[0],
			receive: Parameters<MemoryStorage["commit"]>[1],
			ctx: Context,
		) {
			if (this.pause) {
				this.pause = false;
				entered.resolve();
				await release.promise;
			}
			return super.commit(batches, receive, ctx);
		}
	}
	const storage = new DelayedStorage(),
		session = new SessionImpl(storage);
	const ids = await session.commit(async (tx) => {
		const ids: ConversationId[] = [];
		for (let index = 0; index < 257; index++)
			ids.push((await tx.createConversation({ ownership: { kind: "ownerless" } })).id);
		return ids;
	}, context);
	const called: number[] = [],
		published: number[] = [];
	const full = Promise.withResolvers<void>();
	const observation = session.observeCommits({ advance: ({ seq }) => published.push(seq), end() {} });
	storage.pause = true;
	const pending = ids.map((id, index) =>
		session.commit((tx) => {
			called.push(index);
			if (called.length === 256) full.resolve();
			return tx.appendEntry(id, { kind: `message.${index}` });
		}, context),
	);
	try {
		await entered.promise;
		await full.promise;
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(called).toHaveLength(256);
		expect(published).toEqual([]);
		release.resolve();
		const entries = await Promise.all(pending);
		expect(called).toEqual(Array.from({ length: 257 }, (_, index) => index));
		expect(new Set(entries.map(({ id }) => id)).size).toBe(257);
		expect(published).toHaveLength(257);
		for (let index = 1; index < published.length; index++)
			expect(published[index]).toBeGreaterThan(published[index - 1]!);
		for (const [index, id] of ids.entries())
			expect(
				(await storage.scanEntries({ conversationId: id }, 2, undefined, context)).items.map(({ kind }) => kind),
			).toEqual([`message.${index}`]);
		expect(session.lineSizes).toEqual({ outstanding: 0, unpublished: 0, reads: 0 });
	} finally {
		release.resolve();
		await Promise.allSettled(pending);
		observation.detach();
		await session.close(context);
	}
});
