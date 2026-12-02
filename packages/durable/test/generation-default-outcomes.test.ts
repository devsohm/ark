import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { expect, test } from "vitest";
import { Type } from "typebox";
import { createRegistry, defineTool, Runtime, LiveDoc, MemoryStorage, ToolResultEntry } from "../src/index.ts";

test.each([false, true])("a turn limit with continue policy handles a queued follow-up=%s", async (queued) => {
	const models = createModels();
	const provider = fauxProvider();
	models.setProvider(provider.provider);
	const registry = createRegistry();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let effects = 0;
	registry.install({
		name: "one-turn",
		tools: [
			defineTool({
				name: "work",
				description: "Complete one work item",
				parameters: Type.Object({}),
				async execute(_input, _api, invocation) {
					entered.resolve();
					await awaitWithContext(release.promise, invocation);
					effects++;
					return { output: [{ type: "text", text: "Saved once" }] };
				},
			}),
		],
	});
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("work", {}, { id: "one-work-item" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Follow-up complete"),
	]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, settings: { afterFailedRun: "continue", compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id }, maxTurns: 1 },
		});
		const first = await conversation.submit({ type: "input", content: "Do the work" }, context);
		await entered.promise;
		const next = queued
			? await conversation.submit({ type: "input", content: "Now answer", whenBusy: "followUp" }, context)
			: undefined;
		if (next) expect(await next.status(context)).toMatchObject({ status: "queued" });
		release.resolve();
		expect(await first.wait(context)).toMatchObject({ status: "unanswered", reason: "turn_limit", detail: "1 turn" });
		if (next) expect(await next.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		expect(effects).toBe(1);
		expect(provider.state.callCount).toBe(queued ? 2 : 1);
		const results = (await conversation.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is);
		expect(results).toHaveLength(1);
		expect(results[0]?.model).toMatchObject([
			{ toolCallId: "one-work-item", content: [{ type: "text", text: "Saved once" }] },
		]);
		expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.run).toBeUndefined();
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("a model error without details settles its input and allows a later request", async () => {
	const models = createModels();
	const provider = fauxProvider();
	models.setProvider(provider.provider);
	provider.setResponses([fauxAssistantMessage([], { stopReason: "error" }), fauxAssistantMessage("Recovered")]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry: createRegistry(), settings: { compaction: { enabled: false }, retry: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		expect(
			await (await conversation.submit({ type: "input", content: "Try once" }, context)).wait(context),
		).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: "Model response ended with stop reason error",
		});
		expect(
			await (await conversation.submit({ type: "input", content: "Try again" }, context)).wait(context),
		).toMatchObject({ status: "done" });
		expect(provider.state.callCount).toBe(2);
	} finally {
		await runtime.close(context);
	}
});

test("a progress timer queued during cancellation cannot publish a partial after its stream ends", async () => {
	const models = createModels();
	const provider = fauxProvider({ tokenSize: { min: 1, max: 1 } });
	models.setProvider(provider.provider);
	provider.setResponses([fauxAssistantMessage("First answer"), fauxAssistantMessage("Second answer")]);
	const reports: unknown[] = [];
	let lateCallbacks = 0;
	let partials = 0;
	const interval = 1777;
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry: createRegistry(),
			settings: { compaction: { enabled: false }, progress: { partialIntervalMs: interval } },
			onReport: (report) => reports.push(report),
			setTimer(callback, delay) {
				return () => {
					if (delay !== interval) return;
					queueMicrotask(() => {
						lateCallbacks++;
						callback();
					});
				};
			},
		},
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		const observation = await runtime.observeDoc(
			LiveDoc,
			conversation.id,
			{
				advance(frame) {
					if (frame.kind === "value" && frame.value.generation?.message !== undefined) partials++;
				},
				end() {},
			},
			context,
		);
		try {
			for (const content of ["First request", "Second request"])
				expect(await (await conversation.submit({ type: "input", content }, context)).wait(context)).toMatchObject({
					status: "done",
				});
			await runtime.waitForIdle(context);
			expect(lateCallbacks).toBe(2);
			expect(partials).toBe(0);
			expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
			expect(provider.state.callCount).toBe(2);
			expect(reports).toEqual([]);
		} finally {
			observation?.detach();
		}
	} finally {
		await runtime.close(context);
	}
});
