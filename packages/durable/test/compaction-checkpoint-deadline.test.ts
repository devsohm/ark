import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	CompactionEntry,
	CompactionTask,
	createRegistry,
	Runtime,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	UserEntry,
	type EntryId,
	type TaskId,
} from "../src/index.ts";
import type { CompactionCheckpoint, CompactionInput } from "../src/agents/compaction.ts";
import type { CompactionResult } from "../src/runtime-types.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

test.each([false, true])("a saved compaction retry waits for its deadline, with another retry=%s", async (retry) => {
	const storage = new MemoryStorage(),
		models = createModels(),
		provider = fauxProvider();
	models.setProvider(provider.provider);
	provider.setResponses([
		...(retry ? [fauxAssistantMessage([], { stopReason: "error", errorMessage: "Service overloaded" })] : []),
		fauxAssistantMessage("Retain the original task and its constraints"),
	]);
	const entry = await storage.mintId<EntryId>(),
		taskId = await storage.mintId<TaskId<CompactionResult>>();
	const checkpoint = {
		phase: "retry",
		until: 60000,
		attempt: 1,
		model: { provider: "faux", modelId: "faux-1" },
		thinkingLevel: "off",
		streamOptions: {},
		maxTokens: 1000,
		tail: entry,
		firstKept: entry,
	} satisfies CompactionCheckpoint;
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			{
				type: "entry",
				value: {
					id: entry,
					kind: UserEntry.kind,
					conversationId: ROOT_CONVERSATION_ID,
					model: [{ role: "user", content: "Continue the saved work", timestamp: 0 }],
				},
			},
			{
				type: "task",
				value: {
					id: taskId,
					kind: CompactionTask.definition.name,
					version: CompactionTask.definition.version,
					input: { reason: "manual" } satisfies CompactionInput,
					conversationId: ROOT_CONVERSATION_ID,
					background: false,
					abortRequested: false,
					state: { status: "pending", checkpoint },
				},
			},
		],
		context,
	);
	let now = 1000;
	const runtime = await Runtime.open(
		storage,
		{ models, registry: createRegistry(), now: () => now, settings: { retry: { baseDelayMs: 0 } } },
		context,
	);
	try {
		runtime.resume();
		await expect
			.poll(() => runtime.getTask(taskId, context))
			.toMatchObject({ state: { status: "sleeping", until: 60000 } });
		expect(provider.state.callCount).toBe(0);
		now = 60000;
		runtime.resume();
		expect((await runtime.waitForTask(taskId, context)).state.outcome).toMatchObject({ status: "completed" });
		await runtime.waitForIdle(context);
		expect(provider.state.callCount).toBe(retry ? 2 : 1);
		const conversation = await runtime.conversation(ROOT_CONVERSATION_ID, context);
		if (!conversation) throw new Error("The saved conversation is missing");
		const summaries = (await conversation.entries({}, 10, undefined, context)).items.filter(CompactionEntry.is);
		expect(summaries).toHaveLength(1);
		expect(summaries[0]?.model).toMatchObject([
			{ content: [{ text: expect.stringContaining("Retain the original task and its constraints") }] },
		]);
	} finally {
		await runtime.close(context);
	}
});
