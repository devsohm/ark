import { fauxAssistantMessage, type AssistantMessage, type TextContent } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import { expect, test } from "vitest";
import {
	AssistantEntry,
	CompactionTask,
	GenerationTask,
	LiveDoc,
	MemoryStorage,
	UsageDoc,
	type TaskOutcome,
} from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { settleSchedulerOutcome } from "../src/conversations/live-progress.ts";

const fault = { status: "faulted", error: { message: "Abort handler failed" } } as const;
const orphan = { status: "orphaned", reason: "Removed task implementation" } as const;
const cutoff = {
	status: "faulted",
	error: { message: "Restart limit reached", detail: { reason: "restart_limit" } },
} as const;
type Failure = Extract<TaskOutcome<JsonValue>, { status: "faulted" | "orphaned" }>;

test.each(["fault", "orphan", "cutoff", "answered", "superseded"] as const)(
	"generation scheduler settlement preserves durable conversation state after %s",
	async (mode) => {
		const storage = new MemoryStorage(),
			session = new SessionImpl(storage);
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			const id = await session.commit(
				(tx) =>
					tx.createTask(
						GenerationTask,
						{},
						{
							conversationId: conversation.id,
							ownership: { kind: "conversation" },
						},
					),
				context,
			);
			const message = fauxAssistantMessage("Partial answer");
			const partial = {
				role: message.role,
				api: message.api,
				provider: message.provider,
				model: message.model,
				usage: message.usage,
				stopReason: message.stopReason,
				timestamp: message.timestamp,
				content: [{ type: "text", text: "Partial answer" } satisfies TextContent],
			} satisfies AssistantMessage;
			partial.usage.output = 3;
			partial.usage.totalTokens = 3;
			const outcome: Failure = mode === "orphan" ? orphan : mode === "cutoff" ? cutoff : fault;
			const answer = await session.commit(async (tx) => {
				const currentId =
					mode === "superseded"
						? await tx.createTask(
								GenerationTask,
								{},
								{
									conversationId: conversation.id,
									ownership: { kind: "conversation" },
								},
							)
						: id;
				const answer =
					mode === "answered"
						? await tx.appendEntry(AssistantEntry, conversation.id, {
								model: [fauxAssistantMessage("Saved complete answer")],
							})
						: undefined;
				const live = await tx.doc(LiveDoc, conversation.id);
				live.run = {
					taskId: currentId,
					inputs: [],
					turns: 1,
					...(answer === undefined ? {} : { yield: { answer: answer.id, tasks: [] } }),
				};
				live.generation = { attempt: 1, message: partial };
				return answer;
			}, context);
			const record = await storage.task(id, context);
			if (!record) throw new Error("The generation task was not stored");
			await session.commitWith(async (tx) => {
				tx.setTask({ ...record, memos: undefined, state: { status: "terminal", outcome } });
				await settleSchedulerOutcome(tx, record, outcome);
			}, context);
			const settled = await session.snapshot(LiveDoc, conversation.id, context);
			const entries = (await storage.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items;
			if (mode === "superseded") {
				expect(settled?.run?.taskId).not.toBe(id);
				expect(settled?.generation?.message).toEqual(partial);
				expect(entries).toEqual([]);
			} else {
				expect(settled?.run).toBeUndefined();
				expect(settled?.generation).toBeUndefined();
				if (mode === "answered") {
					expect(settled?.runFailure).toBeUndefined();
					expect(entries.map((entry) => entry.id)).toEqual([answer?.id]);
				} else {
					expect(settled?.runFailure).toMatchObject({
						taskId: id,
						inputs: [],
						reason: mode === "cutoff" ? "aborted" : mode === "orphan" ? "orphaned" : "faulted",
					});
					if (mode === "cutoff") expect(entries).toEqual([]);
					else {
						expect(entries.map((entry) => ({ kind: entry.kind, model: entry.model }))).toEqual([
							{ kind: AssistantEntry.kind, model: [{ ...partial, stopReason: "aborted" }] },
						]);
						expect(
							(await session.snapshot(UsageDoc, conversation.id, context))?.models[
								`${partial.provider}/${partial.model}`
							],
						).toMatchObject({ output: 3, totalTokens: 3 });
						await session.commitWith((tx) => settleSchedulerOutcome(tx, record, outcome), context);
						expect(
							(await storage.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items,
						).toEqual(entries);
						expect(
							(await session.snapshot(UsageDoc, conversation.id, context))?.models[
								`${partial.provider}/${partial.model}`
							]?.output,
						).toBe(3);
					}
				}
			}
		} finally {
			await session.close(context);
		}
	},
);

test.each(["fault", "orphan", "cutoff"] as const)(
	"compaction scheduler settlement clears its active status after %s",
	async (mode) => {
		const storage = new MemoryStorage(),
			session = new SessionImpl(storage);
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			const id = await session.commit(
				(tx) =>
					tx.createTask(
						CompactionTask,
						{ reason: "manual" },
						{
							conversationId: conversation.id,
							ownership: { kind: "conversation" },
						},
					),
				context,
			);
			await session.commit(async (tx) => {
				(await tx.doc(LiveDoc, conversation.id)).compactions = [
					{ taskId: id, trigger: "manual", blocking: true, attempt: 1 },
				];
			}, context);
			const record = await storage.task(id, context);
			if (!record) throw new Error("The compaction task was not stored");
			const outcome: Failure = mode === "orphan" ? orphan : mode === "cutoff" ? cutoff : fault;
			await session.commitWith(async (tx) => {
				tx.setTask({ ...record, memos: undefined, state: { status: "terminal", outcome } });
				await settleSchedulerOutcome(tx, record, outcome);
			}, context);
			const live = await session.snapshot(LiveDoc, conversation.id, context);
			expect(live?.compactions).toBeUndefined();
			if (mode === "cutoff") expect(live?.compactionFailure).toBeUndefined();
			else
				expect(live?.compactionFailure).toEqual({
					taskId: id,
					trigger: "manual",
					error: mode === "orphan" ? orphan.reason : fault.error.message,
				});
		} finally {
			await session.close(context);
		}
	},
);
