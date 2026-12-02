import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	defineTask,
	GenerationTask,
	Runtime,
	hook,
	hookTask,
	LiveDoc,
	MemoryStorage,
} from "../src/index.ts";

test("cancelling an after-run review preserves the answer that was already delivered", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		entered = Promise.withResolvers<void>(),
		reports: unknown[] = [];
	models.setProvider(provider.provider);
	provider.setResponses([fauxAssistantMessage("The committed answer")]);
	const Review = defineTask<null, { phase: "run" }, null>({
		name: "cancellable-review",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, _runtime, ctx) {
				entered.resolve();
				await awaitWithContext(new Promise<void>(() => {}), ctx);
			},
		},
		async abort(_task, runtime, ctx) {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	registry.install({
		name: "review",
		tasks: [Review],
		hooks: [hook(GenerationTask, { afterRun: () => ({ tasks: [hookTask(Review, null)] }) })],
	});
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, onReport: (report) => reports.push(report), settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		const submission = await conversation.submit({ type: "input", content: "Answer and review" }, context);
		const delivered = await submission.wait(context);
		expect(delivered.status).toBe("done");
		await entered.promise;
		const live = await runtime.snapshot(LiveDoc, conversation.id, context);
		if (!live?.run?.afterRun?.tasks?.length) throw new Error("Expected a pending after-run review");
		const owner = live.run.taskId;
		await runtime.abortTask(owner, context);
		expect((await runtime.waitForTask(owner, context)).state.outcome.status).toBe("aborted");
		await runtime.waitForIdle(context);
		expect(await submission.status(context)).toEqual(delivered);
		expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		expect((await conversation.entries({}, 100, undefined, context)).items.filter(AssistantEntry.is)).toHaveLength(1);
		for (const id of live.run.afterRun.tasks)
			expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		expect(provider.state.callCount).toBe(1);
		expect(reports).toEqual([]);
	} finally {
		await runtime.close(context);
	}
});
