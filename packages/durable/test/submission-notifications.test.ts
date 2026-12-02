import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createSession, defineTask, MemoryStorage, SubmissionSettled } from "../src/index.ts";
import { readSignal } from "../src/tasks/signals.ts";

const Receiver = defineTask<null, { phase: "complete" }, null>({
	name: "submission-receiver",
	version: 1,
	initial: () => ({ phase: "complete" }),
	phases: {
		complete: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

test.each(["queued", "unanswered"] as const)(
	"submission notifications follow settlement order when a %s record shares a signal key",
	async (status) => {
		const storage = new MemoryStorage(),
			session = createSession(storage);
		try {
			const { conversationId, taskId } = await session.commit(async (tx) => {
				const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
				const taskId = await tx.createTask(Receiver, null, {
					conversationId: conversation.id,
					ownership: { kind: "conversation" },
				});
				return { conversationId: conversation.id, taskId };
			}, context);
			const { first, second } = await session.commit(async (tx) => {
				const create = { type: "write", status: "queued", conversationId, notify: { taskId, key: "receipt" } } as const;
				const first = await tx.createSubmission(create),
					second = await tx.createSubmission(
						status === "queued" ? create : { ...create, status, reason: "second finished first" },
					);
				if (status === "queued")
					tx.settleSubmission(second.id, { status: "unanswered", reason: "second finished first" });
				tx.settleSubmission(first.id, { status: "unanswered", reason: "first finished later" });
				return { first, second };
			}, context);
			const record = await storage.task(taskId, context);
			expect(readSignal(record?.memos, SubmissionSettled, "receipt")).toMatchObject({
				kind: "value",
				value: { id: second.id, status: "unanswered", reason: "second finished first" },
			});
			expect(await storage.submission(first.id, context)).toMatchObject({ status: "unanswered" });
			expect(await storage.submission(second.id, context)).toMatchObject({ status: "unanswered" });
		} finally {
			await session.close(context);
		}
	},
);
