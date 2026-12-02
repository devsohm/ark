import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type Message } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import { expect, test } from "vitest";
import {
	CompactionTask,
	createRegistry,
	Runtime,
	LiveDoc,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	type DocumentId,
	type EntryId,
	type Report,
	type TaskId,
} from "../src/index.ts";
import {
	selectCut,
	serializeConversation,
	type CompactionCheckpoint,
	type SummaryRequest,
} from "../src/agents/compaction.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

test("compaction can retain a newer user message when an earlier tool call has no recorded result", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	try {
		const conversation = await runtime.root(context);
		await conversation.commit(async (tx) => {
			for (const model of [
				[{ role: "user", content: "old request ".repeat(100), timestamp: 1 }],
				[fauxAssistantMessage([fauxToolCall("read", {}, { id: "unanswered" })], { stopReason: "toolUse" })],
				[{ role: "user", content: "newer request ".repeat(100), timestamp: 2 }],
			] satisfies Message[][])
				await tx.appendEntry(conversation.id, { kind: "history", model });
		}, context);
		const view = await conversation.context(context);
		expect(view.contributions).toHaveLength(3);
		expect(selectCut(view, 100)).toBe(2);
	} finally {
		await runtime.close(context);
	}
});

test("summary serialization keeps calls and bounded results without reasoning, images or system instructions", () => {
	const output = "abcdefghij".repeat(201);
	const result = (text: string): Message => ({
		role: "toolResult",
		toolCallId: "read-config",
		toolName: "read",
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 3,
	});
	const messages: Message[] = [
		{ role: "system", content: "SYSTEM-INSTRUCTIONS", timestamp: 0 },
		{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "BINARY-CONTENT" }], timestamp: 1 },
		{ role: "user", content: [{ type: "text", text: "Check configuration" }], timestamp: 2 },
		fauxAssistantMessage([
			{ type: "thinking", thinking: "PRIVATE-REASONING" },
			{ type: "text", text: "I will inspect the file." },
			fauxToolCall("read", { path: "config.json", options: { mode: "brief" }, limit: 10 }, { id: "read-config" }),
		]),
		result(""),
		result("short result"),
		result(output),
	];
	const serialized = serializeConversation(messages);
	expect(serialized).toBe(
		[
			"[User]: Check configuration",
			"[Assistant]: I will inspect the file.",
			'[Assistant tool calls]: read(path="config.json", options={"mode":"brief"}, limit=10)',
			"[Tool result]: short result",
			`[Tool result]: ${output.slice(0, 2000)}\n\n[... 10 more characters truncated]`,
		].join("\n\n"),
	);
	expect(serialized).not.toMatch(/PRIVATE-REASONING|BINARY-CONTENT|SYSTEM-INSTRUCTIONS/);
});

test.each(["matching-result", "unrelated-result", "new-assistant"] as const)(
	"compaction chooses a complete conversation boundary across %s",
	async (mode) => {
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry: createRegistry() },
			context,
		);
		try {
			const conversation = await runtime.root(context);
			const contributions: Message[][] = [
				[{ role: "user", content: "old history ".repeat(100), timestamp: 1 }],
				[fauxAssistantMessage([fauxToolCall("read", {}, { id: "pending" })], { stopReason: "toolUse" })],
				[{ role: "user", content: "intervening input ".repeat(100), timestamp: 2 }],
				...(mode === "new-assistant" ? [[fauxAssistantMessage("New assistant response")]] : []),
				[
					{
						role: "toolResult",
						toolCallId: mode === "unrelated-result" ? "another-call" : "pending",
						toolName: "read",
						content: [{ type: "text", text: "completed" }],
						isError: false,
						timestamp: 3,
					},
				],
				[fauxAssistantMessage("Final response")],
			];
			await conversation.commit(async (tx) => {
				for (const model of contributions) await tx.appendEntry(conversation.id, { kind: "boundary", model });
			}, context);
			const view = await conversation.context(context);
			expect(view.contributions).toEqual(contributions);
			expect(selectCut(view, 100)).toBe(mode === "matching-result" ? 4 : 2);
		} finally {
			await runtime.close(context);
		}
	},
);

test.each(["select", "summarize", "retry"] as const)(
	"a recovered compaction at its restart limit fails from %s without another provider request",
	async (phase) => {
		const storage = new MemoryStorage(),
			models = createModels(),
			provider = fauxProvider(),
			reports: Report[] = [];
		models.setProvider(provider.provider);
		const taskId = await storage.mintId<TaskId<JsonValue>>(),
			documentId = await storage.mintId<DocumentId>(),
			entryId = await storage.mintId<EntryId>();
		const request = {
			attempt: 1,
			model: { provider: "faux", modelId: "faux-1" },
			thinkingLevel: "off",
			streamOptions: {},
			maxTokens: 64,
			tail: entryId,
			firstKept: entryId,
		} satisfies SummaryRequest;
		const checkpoint = (
			phase === "select"
				? { phase }
				: phase === "summarize"
					? { phase, ...request }
					: { phase, ...request, until: Date.now() - 1 }
		) satisfies CompactionCheckpoint;
		await commitWrites(
			storage,
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				{
					type: "entry",
					value: {
						id: entryId,
						conversationId: ROOT_CONVERSATION_ID,
						kind: "history",
						model: [{ role: "user", content: "Preserve this saved history", timestamp: 1 }],
					},
				},
				{
					type: "task",
					value: {
						id: taskId,
						kind: CompactionTask.definition.name,
						version: CompactionTask.definition.version,
						conversationId: ROOT_CONVERSATION_ID,
						input: { reason: "manual" },
						background: false,
						abortRequested: false,
						state: { status: "running", checkpoint },
					},
				},
				{
					type: "document.create",
					record: {
						id: documentId,
						kind: LiveDoc.definition.kind,
						scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
						history: "latest",
						fork: "initial",
					},
					content: {
						kind: "base",
						version: LiveDoc.definition.version,
						value: { compactions: [{ taskId, trigger: "manual", blocking: false, attempt: 1 }] },
					},
				},
			],
			context,
		);
		const runtime = await Runtime.open(
			storage,
			{ models, registry: createRegistry(), settings: { restartLimit: 1 }, onReport: (report) => reports.push(report) },
			context,
		);
		try {
			runtime.resume();
			const settled = await runtime.waitForTask(taskId, context);
			expect(settled.state.outcome).toEqual({
				status: "failed",
				error: { message: "Compaction was interrupted once", detail: { reason: "restart_limit" } },
			});
			expect(await runtime.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context)).toEqual({
				compactionFailure: { taskId, trigger: "manual", error: "Compaction was interrupted once" },
			});
			expect(provider.state.callCount).toBe(0);
			await expect
				.poll(() => reports)
				.toContainEqual(expect.objectContaining({ kind: "task_interrupted", reason: "restart_limit", restarts: 1 }));
			expect((await runtime.conversation(ROOT_CONVERSATION_ID, context))?.id).toBe(ROOT_CONVERSATION_ID);
		} finally {
			await runtime.close(context);
		}
	},
);
