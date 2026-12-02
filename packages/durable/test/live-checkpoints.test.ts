import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { idFromNumber } from "../src/identifiers.ts";
import { createSession, LiveDoc, MemoryStorage, type TaskId } from "../src/index.ts";
import { findSlot } from "../src/conversations/live-progress.ts";

test("live snapshots reset their replay chain after nested work stops running", async () => {
	const storage = new MemoryStorage();
	const session = createSession(storage);
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		await session.commit((tx) => tx.doc(LiveDoc, conversation.id), context);
		const document = await storage.findDocument(
			{ kind: LiveDoc.definition.kind, scope: { kind: "conversation", conversationId: conversation.id } },
			"current",
			context,
		);
		if (!document) throw new Error("The live document was not stored");
		const parent = idFromNumber<TaskId>(2),
			task = idFromNumber<TaskId>(3);
		for (const status of ["running", "sleeping", "running", "waiting", "pending", "done"] as const) {
			await session.commit(async (tx) => {
				const live = await tx.doc(LiveDoc, conversation.id);
				live.nestedTools = [
					{
						callId: "parent/child",
						parentCallId: "parent",
						parentTaskId: parent,
						taskId: task,
						name: "child",
						arguments: {},
						status,
					},
				];
				expect(findSlot(live, parent)).toBeUndefined();
				expect(findSlot(live, task)).toMatchObject({ kind: "nested", slot: { taskId: task, status } });
			}, context);
			const stored = await storage.document(document.id, "current", context);
			if (!stored) throw new Error("The live document was lost");
			expect(stored.value).toMatchObject({ nestedTools: [{ status }] });
			if (status === "running") expect(stored.deltasSinceBase).toBeGreaterThan(0);
			else expect(stored.deltasSinceBase).toBe(0);
		}
		await session.commit(async (tx) => {
			(await tx.doc(LiveDoc, conversation.id)).generation = { attempt: 1 };
		}, context);
		expect((await storage.document(document.id, "current", context))?.deltasSinceBase).toBeGreaterThan(0);
		await session.commit(async (tx) => {
			delete (await tx.doc(LiveDoc, conversation.id)).generation;
		}, context);
		expect((await storage.document(document.id, "current", context))?.deltasSinceBase).toBe(0);
	} finally {
		await session.close(context);
	}
});
