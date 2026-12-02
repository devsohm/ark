import { createModels, fauxAssistantMessage, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	defineTool,
	Runtime,
	hook,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
} from "../src/index.ts";
import type { ToolTaskCheckpoint } from "../src/agents/tool-execution.ts";

test.each(["execute", "gate", "parked", "abort"] as const)(
	"a detached %s tool settles without a live tool card",
	async (mode) => {
		const registry = createRegistry();
		let executions = 0,
			gates = 0;
		registry.install({
			name: "saved-cardless-tool",
			tools: [
				defineTool({
					name: "restore",
					description: "Restore saved work",
					parameters: Type.Object({}),
					replay: "safe",
					async execute() {
						executions++;
						if (mode === "parked" && executions === 1) return { kind: "sleep", until: 0 };
						return { output: [{ type: "text", text: "restored output" }] };
					},
				}),
			],
			hooks: [
				hook(ToolTask, {
					beforeTool() {
						if (mode === "gate" && gates++ === 0) return { sleep: { until: 0 } };
					},
				}),
			],
		});
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry, now: () => 1000, settings: { compaction: { enabled: false } } },
			context,
		);
		try {
			const root = await runtime.root(context);
			const id = await root.commit(async (tx) => {
				const assistant = await tx.appendEntry(AssistantEntry, root.id, {
					model: [fauxAssistantMessage([fauxToolCall("restore", {}, { id: "saved-call" })], { stopReason: "toolUse" })],
				});
				const checkpoint: ToolTaskCheckpoint =
					mode === "gate" || mode === "abort" ? { phase: "call" } : { phase: mode, arguments: {}, replay: "safe" };
				return tx.createTask(
					{ definition: { ...ToolTask.definition, initial: () => checkpoint } },
					{ kind: "model", assistant: assistant.id, callId: "saved-call" },
					{ ownership: { kind: "conversation" } },
				);
			}, context);
			if (mode === "abort") await runtime.abortTask(id, context);
			runtime.resume();
			expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe(
				mode === "abort" ? "aborted" : "completed",
			);
			expect(executions).toBe(mode === "abort" ? 0 : mode === "parked" ? 2 : 1);
			expect(gates).toBe(mode === "gate" ? 2 : 0);
			const results = (await root.entries({}, 10, undefined, context)).items.filter(ToolResultEntry.is);
			expect(results).toHaveLength(1);
			expect(results[0]?.model?.[0]).toMatchObject({
				role: "toolResult",
				toolCallId: "saved-call",
				isError: mode === "abort",
			});
			if (mode === "abort")
				expect(results[0]?.data?.diagnostics).toContainEqual({
					severity: "error",
					code: "aborted",
					message: "Tool restore was aborted",
				});
			else expect(results[0]?.model?.[0]?.content).toEqual([{ type: "text", text: "restored output" }]);
			expect((await runtime.snapshot(LiveDoc, root.id, context))?.tools).toBeUndefined();
		} finally {
			await runtime.close(context);
		}
	},
);
