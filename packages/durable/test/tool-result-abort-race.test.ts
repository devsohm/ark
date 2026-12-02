import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	createRegistry,
	defineTool,
	Runtime,
	hook,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
	type TaskId,
} from "../src/index.ts";

test("aborting a tool while its result hook is completing leaves one aborted result and a usable conversation", async () => {
	const entered = Promise.withResolvers<TaskId>();
	const release = Promise.withResolvers<void>();
	const interrupted = Promise.withResolvers<void>();
	const registry = createRegistry();
	registry.install({
		name: "measurements",
		tools: [
			defineTool({
				name: "measure",
				description: "Measure a value",
				parameters: Type.Object({}),
				structuredOutputSchema: Type.Number(),
				async execute() {
					return { output: [{ type: "text", text: "3" }], structuredOutput: 3 };
				},
			}),
		],
		hooks: [
			hook(ToolTask, {
				async afterTool(_call, result, api, ctx) {
					if (result.diagnostics?.some((item) => item.code === "aborted")) return;
					if (!ctx.abortSignal) throw new Error("The running hook must have a cancellation signal");
					ctx.abortSignal.addEventListener("abort", () => interrupted.resolve(), { once: true });
					entered.resolve(api.taskId);
					await release.promise;
					return { ...result, structuredOutput: "invalid replacement" };
				},
			}),
		],
	});
	const models = createModels(),
		provider = fauxProvider();
	models.setProvider(provider.provider);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: "faux", modelId: provider.getModel().id } },
		});
		provider.setResponses([
			fauxAssistantMessage([fauxToolCall("measure", {}, { id: "measurement" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Measurement stopped"),
			fauxAssistantMessage("The later turn finished"),
		]);
		const submission = await conversation.submit({ type: "input", content: "Measure the value" }, context);
		const toolId = await entered.promise;
		const stopping = runtime.abortTask(toolId, context);
		await interrupted.promise;
		release.resolve();
		await stopping;
		expect(await submission.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		const results = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items.filter(
			ToolResultEntry.is,
		);
		expect(results).toHaveLength(1);
		expect(results[0]?.data?.diagnostics).toContainEqual(expect.objectContaining({ code: "aborted" }));
		expect(results[0]?.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
		expect(await runtime.getTask(toolId, context)).toMatchObject({
			state: { status: "terminal", outcome: { status: "aborted" } },
		});
		expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		const later = await conversation.submit({ type: "input", content: "Continue with another turn" }, context);
		expect(await later.wait(context)).toMatchObject({ status: "done" });
		expect(provider.state.callCount).toBe(3);
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});
