import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { defineDoc, MemoryStorage } from "../src/index.ts";
import { SessionImpl, type ObservedCommit } from "../src/session/session.ts";

test("deferred publication notifies later listeners and fails with the first listener error", async () => {
	const Progress = defineDoc({
		kind: "deferred-listener-progress",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const failure = new Error("The first listener failed");
	const storage = new MemoryStorage();
	const session = new SessionImpl(storage);
	try {
		const conversation = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await tx.doc(Progress, conversation.id);
			return conversation;
		}, context);
		const seen: ObservedCommit[] = [];
		let failures = 0;
		session.followCommits(() => {
			failures++;
			throw failure;
		});
		session.followCommits(() => {
			failures++;
			throw new Error("The second listener failed");
		});
		session.followCommits((publication) => seen.push(publication));
		await session.commit(
			async (tx) => {
				(await tx.doc(Progress, conversation.id)).count = 7;
			},
			context,
			{ persistence: { kind: "deferred", withinMs: Infinity } },
		);
		expect(seen).toMatchObject([{ kind: "memory", changes: [{ value: { count: 7 } }] }]);
		expect(failures).toBe(2);
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		await expect(session.snapshot(Progress, conversation.id, context)).rejects.toMatchObject({
			name: "SessionFailed",
			cause: failure,
		});
	} finally {
		await session.close(context);
	}
});
