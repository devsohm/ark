import { createModels, fauxAssistantMessage, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	defineTool,
	Runtime,
	LiveDoc,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	ToolResultEntry,
	ToolTask,
} from "../src/index.ts";
import type { ToolTaskCheckpoint } from "../src/agents/tool-execution.ts";
import type { DocumentId, EntryId, JsonObject, TaskId } from "../src/types.ts";
import type { JsonValue } from "@ark/core/json";
import { commitWrites } from "../src/conformance/commit-writes.ts";

const scenarios = [
	"cutoff-call",
	"cutoff-parked",
	"abandoned-call",
	"abandoned-execute",
	"abandoned-parked",
	"unoffered-abort",
	"unsafe-wake",
] as const;
test.each(scenarios)("a restored tool settles %s without repeating its effect", async (scenario) => {
	const storage = new MemoryStorage(),
		registry = createRegistry();
	let executed = 0;
	const cancelled: unknown[] = [];
	registry.install({
		name: "saved-tools",
		tools: [
			defineTool({
				name: "saved",
				description: "Run a saved operation",
				parameters: Type.Object({ value: Type.Integer() }),
				replay: "safe",
				async execute() {
					executed++;
					return { output: [{ type: "text", text: "unexpected execution" }] };
				},
				async cancel(args, api) {
					cancelled.push({ args, checkpoint: api.checkpoint });
				},
			}),
		],
	});
	const assistant = await storage.mintId<EntryId>(),
		taskId = await storage.mintId<TaskId<JsonValue>>(),
		documentId = await storage.mintId<DocumentId>();
	const cutoff = scenario.startsWith("cutoff"),
		abort = scenario.startsWith("abandoned") || scenario === "unoffered-abort";
	const args = { value: 3 },
		checkpoint: JsonObject = { ticket: 42 };
	let phase: JsonObject;
	if (scenario.endsWith("parked"))
		phase = { phase: "parked", arguments: args, replay: "safe", checkpoint } satisfies ToolTaskCheckpoint;
	else if (scenario.endsWith("execute") || scenario === "unsafe-wake") {
		phase = { phase: "execute", arguments: args, replay: "unsafe", checkpoint } satisfies ToolTaskCheckpoint;
		if (scenario === "unsafe-wake") phase.wake = { reason: "signal", signal: "saved.ready", key: "ticket" };
	} else phase = { phase: "call" } satisfies ToolTaskCheckpoint;
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			{
				type: "entry",
				value: {
					id: assistant,
					kind: AssistantEntry.kind,
					conversationId: ROOT_CONVERSATION_ID,
					model: [
						fauxAssistantMessage([fauxToolCall("saved", args, { id: "restored-call" })], { stopReason: "toolUse" }),
					],
				},
			},
			{
				type: "task",
				value: {
					id: taskId,
					kind: ToolTask.definition.name,
					version: ToolTask.definition.version,
					conversationId: ROOT_CONVERSATION_ID,
					input: {
						kind: "model",
						assistant,
						callId: "restored-call",
						...(scenario === "unoffered-abort" ? { unoffered: true } : {}),
					},
					background: false,
					abortRequested: abort,
					...(scenario === "abandoned-parked" ? { abandonOnRestart: true } : {}),
					...(abort ? { abortReason: "restart" as const } : {}),
					restarts: cutoff ? 1 : 0,
					state: { status: "running", checkpoint: phase },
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
					value: { tools: [{ name: "saved", callId: "restored-call", taskId, status: "pending" }] },
				},
			},
		],
		context,
	);
	const runtime = await Runtime.open(
		storage,
		{ registry, models: createModels(), settings: { restartLimit: cutoff ? 2 : 5 } },
		context,
	);
	try {
		runtime.resume();
		const settled = await runtime.waitForTask(taskId, context);
		expect(settled.state.status).toBe("terminal");
		expect(executed).toBe(0);
		const expected = cutoff
			? "restart_limit"
			: scenario === "unoffered-abort"
				? "tool_unavailable"
				: scenario === "abandoned-execute" || scenario === "unsafe-wake"
					? "interrupted"
					: "abandoned";
		const conversation = await runtime.conversation(ROOT_CONVERSATION_ID, context);
		if (!conversation) throw new Error("Missing restored conversation");
		const results = (await conversation.entries({}, 20, undefined, context)).items.filter(ToolResultEntry.is);
		expect(results).toHaveLength(1);
		expect(results[0]?.data?.diagnostics).toContainEqual(expect.objectContaining({ code: expected }));
		expect(results[0]?.model?.[0]).toMatchObject({ role: "toolResult", toolCallId: "restored-call", isError: true });
		expect(cancelled).toEqual(
			scenario === "abandoned-parked" || scenario === "unsafe-wake" ? [{ args, checkpoint }] : [],
		);
		expect((await runtime.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))?.tools?.[0]?.status).toBe("done");
	} finally {
		await runtime.close(context);
	}
});
