import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	createRegistry,
	defineTool,
	Runtime,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	type Report,
} from "../src/index.ts";

test("invalid skipped-byte progress reports its error without preventing a valid final tool receipt", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		reported = Promise.withResolvers<void>();
	const reports: Report[] = [];
	let executions = 0;
	models.setProvider(provider.provider);
	registry.install({
		name: "preview-failure",
		tools: [
			defineTool({
				name: "preview",
				description: "Finish after a refused preview",
				parameters: Type.Object({}),
				outputLimits: { retain: "tail" },
				async execute(_args, api) {
					executions++;
					api.output("Preview", { bytes: Infinity, newlines: 0, endsWithNewline: false });
					await reported.promise;
					return { output: [{ type: "text", text: "Final result" }] };
				},
			}),
		],
	});
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("preview", {}, { id: "preview-call" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Finished"),
	]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry,
			settings: { compaction: { enabled: false }, progress: { outputIntervalMs: 0 } },
			onReport(report) {
				reports.push(report);
				reported.resolve();
			},
		},
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		const submission = await conversation.submit({ type: "input", content: "Run the preview tool" }, context);
		expect(await submission.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		expect(reports).toHaveLength(1);
		expect(reports[0]).toMatchObject({ kind: "task_error", error: expect.any(TypeError) });
		const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items.filter(
			ToolResultEntry.is,
		);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.model?.[0]).toMatchObject({
			role: "toolResult",
			toolCallId: "preview-call",
			isError: false,
			content: [{ type: "text", text: "Final result" }],
		});
		expect(executions).toBe(1);
		expect(provider.state.callCount).toBe(2);
		expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
	} finally {
		reported.resolve();
		await runtime.close(context);
	}
});
