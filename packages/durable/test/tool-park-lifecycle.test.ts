import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineTool, Runtime, hook, LiveDoc, MemoryStorage, ToolTask } from "../src/index.ts";

test.each(["conversation", "task"] as const)(
	"cancelling the %s while a tool prepares to park cleans up the external job once",
	async (target) => {
		const entered = Promise.withResolvers<void>(),
			cancelled = Promise.withResolvers<void>(),
			returnPark = Promise.withResolvers<void>();
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		models.setProvider(provider.provider);
		let executions = 0;
		const cleanup: unknown[] = [];
		registry.install({
			name: "external-jobs",
			tools: [
				defineTool({
					name: "external-job",
					description: "Submit external work and wait for its result",
					parameters: Type.Object({}),
					async execute(_args, _api, ctx) {
						executions++;
						ctx.abortSignal?.addEventListener("abort", () => cancelled.resolve(), { once: true });
						entered.resolve();
						await returnPark.promise;
						return { kind: "sleep", until: 60000, checkpoint: { ticket: "external-17" } };
					},
					async cancel(args, api) {
						cleanup.push({ args, checkpoint: api.checkpoint });
					},
				}),
			],
		});
		provider.setResponses([
			fauxAssistantMessage([fauxToolCall("external-job", {}, { id: "external-call" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("The call was cancelled"),
		]);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models, registry, now: () => 1000, settings: { compaction: { enabled: false } } },
			context,
		);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			await conversation.submit({ type: "input", content: "Submit the job" }, context);
			await entered.promise;
			const tasks = await runtime.commit(
				(tx) => tx.scanTasks({ conversationId: conversation.id, kind: ToolTask.definition.name }, 10),
				context,
			);
			const task = tasks.items[0];
			if (!task) throw new Error("The external tool has no saved task");
			const stopping = target === "conversation" ? conversation.abort(context) : runtime.abortTask(task.id, context);
			await cancelled.promise;
			returnPark.resolve();
			await stopping;
			const settled = await runtime.waitForTask(task.id, context);
			await runtime.waitForIdle(context);
			expect(settled.state.outcome.status).toBe("aborted");
			expect(cleanup).toEqual([{ args: {}, checkpoint: { ticket: "external-17" } }]);
			expect(executions).toBe(1);
			expect(
				(await runtime.snapshot(LiveDoc, conversation.id, context))?.tools?.every((slot) => slot.status === "done") ??
					true,
			).toBe(true);
		} finally {
			returnPark.resolve();
			await runtime.close(context);
		}
	},
);

test("shutdown during a refused admission-park write does not turn cancellation into a tool result", async () => {
	const writing = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		failure = new Error("The parking checkpoint could not be stored");
	class Storage extends MemoryStorage {
		closes = 0;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			if (
				args[0].some((writes) =>
					writes.some(
						(write) =>
							write.type === "task" &&
							write.value.kind === ToolTask.definition.name &&
							write.value.state.status === "sleeping",
					),
				)
			) {
				writing.resolve();
				await release.promise;
				return { kind: "refused", stored: 0, refused: failure };
			}
			return super.commit(...args);
		}
		override async close(current: Parameters<MemoryStorage["close"]>[0]) {
			this.closes++;
			await super.close(current);
		}
	}
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		storage = new Storage();
	let executions = 0;
	const results: unknown[] = [];
	models.setProvider(provider.provider);
	registry.install({
		name: "gated",
		tools: [
			defineTool({
				name: "gated",
				description: "Wait for admission before execution",
				parameters: Type.Object({}),
				async execute() {
					executions++;
					return { output: [] };
				},
			}),
		],
		hooks: [
			hook(ToolTask, {
				beforeTool: () => ({ sleep: { until: Date.now() + 60000 } }),
				afterTool(_call, result) {
					results.push(result);
				},
			}),
		],
	});
	provider.setResponses([fauxAssistantMessage([fauxToolCall("gated", {})], { stopReason: "toolUse" })]);
	const runtime = await Runtime.open(storage, { models, registry }, context);
	let closing: Promise<void> | undefined;
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		await conversation.submit({ type: "input", content: "Run the gated tool" }, context);
		await writing.promise;
		closing = runtime.close(context);
		release.resolve();
		await closing;
		expect(await runtime.closed).toEqual({ kind: "failed", error: failure });
		expect(executions).toBe(0);
		expect(results).toEqual([]);
		expect(storage.closes).toBe(1);
	} finally {
		release.resolve();
		await closing;
		await runtime.close(context);
	}
});

test("closing while an external tool prepares to park leaves its intent for recovery without cancelling the job", async () => {
	const entered = Promise.withResolvers<void>(),
		stopping = Promise.withResolvers<void>(),
		returnPark = Promise.withResolvers<void>(),
		models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	const cancelled: unknown[] = [],
		results: unknown[] = [];
	models.setProvider(provider.provider);
	registry.install({
		name: "recoverable-external-job",
		tools: [
			defineTool({
				name: "external-job",
				description: "Submit an external job",
				parameters: Type.Object({}),
				async execute(_args, _api, ctx) {
					ctx.abortSignal?.addEventListener("abort", () => stopping.resolve(), { once: true });
					entered.resolve();
					await returnPark.promise;
					return { kind: "sleep", until: Date.now() + 60000, checkpoint: { ticket: "keep-this-job" } };
				},
				async cancel(_args, api) {
					cancelled.push(api.checkpoint);
				},
			}),
		],
		hooks: [
			hook(ToolTask, {
				afterTool: (_call, result) => {
					results.push(result);
				},
			}),
		],
	});
	provider.setResponses([fauxAssistantMessage([fauxToolCall("external-job", {})], { stopReason: "toolUse" })]);
	const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		await conversation.submit({ type: "input", content: "Start the external job" }, context);
		await entered.promise;
		const closing = runtime.close(context);
		await stopping.promise;
		returnPark.resolve();
		await closing;
		expect(await runtime.closed).toEqual({ kind: "closed" });
		expect(cancelled).toEqual([]);
		expect(results).toEqual([]);
		expect(provider.state.callCount).toBe(1);
	} finally {
		returnPark.resolve();
		await runtime.close(context);
	}
});
