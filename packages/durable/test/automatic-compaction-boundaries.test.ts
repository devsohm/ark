import { createModels, fauxAssistantMessage, fauxProvider, type Message } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	CompactionEntry,
	CompactionTask,
	createRegistry,
	Runtime,
	hook,
	LiveDoc,
	MemoryStorage,
	type TaskId,
} from "../src/index.ts";

const earlierQuestion = "earlier requirements ".repeat(200);
const earlierAnswer = "earlier findings ".repeat(200);

async function open(contextWindow: number) {
	const models = createModels(),
		provider = fauxProvider({ models: [{ id: "faux-1", contextWindow }] }),
		registry = createRegistry();
	models.setProvider(provider.provider);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry,
			settings: { compaction: { enabled: true, reserveTokens: 0, keepRecentTokens: 8, backgroundTokens: 0 } },
		},
		context,
	);
	const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
	await conversation.commit(async (tx) => {
		await tx.appendEntry(conversation.id, {
			kind: "history",
			model: [{ role: "user", content: earlierQuestion, timestamp: 1 }],
		});
		await tx.appendEntry(conversation.id, {
			kind: "history",
			model: [fauxAssistantMessage(earlierAnswer)],
		});
	}, context);
	return { runtime, conversation, provider, registry };
}

test("a model without a known context window retains history and skips automatic compaction", async () => {
	const app = await open(0);
	const requests: (readonly Message[])[] = [];
	try {
		app.provider.setResponses([
			(request) => {
				requests.push(request.messages);
				return fauxAssistantMessage("Answer with the complete history");
			},
		]);
		const before = (await app.conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
		const input = await app.conversation.submit({ type: "input", content: "Continue the work" }, context);
		expect(await input.wait(context)).toMatchObject({ status: "done" });
		await app.runtime.waitForIdle(context);
		const after = (await app.conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
		expect(after.slice(0, before.length)).toEqual(before);
		expect(after.filter(CompactionEntry.is)).toEqual([]);
		expect(app.provider.state.callCount).toBe(1);
		expect(requests).toHaveLength(1);
		expect(requests.flat()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ role: "user", content: earlierQuestion }),
				expect.objectContaining({ role: "assistant", content: [{ type: "text", text: earlierAnswer }] }),
			]),
		);
		expect((await app.conversation.context(context)).messages).toEqual(
			expect.arrayContaining(before.flatMap((entry) => entry.model ?? [])),
		);
	} finally {
		await app.runtime.close(context);
	}
});

test("aborting a blocking compaction fails its run without a model request and permits a later turn", async () => {
	const app = await open(64);
	const entered = Promise.withResolvers<TaskId>();
	app.registry.install({
		name: "hold-summary",
		hooks: [
			hook(CompactionTask, {
				async beforeCompact(_input, api, ctx) {
					entered.resolve(api.taskId);
					await awaitWithContext(new Promise<void>(() => {}), ctx);
				},
			}),
		],
	});
	try {
		const input = await app.conversation.submit({ type: "input", content: "Continue the work" }, context);
		const compaction = await entered.promise;
		const live = await app.runtime.snapshot(LiveDoc, app.conversation.id, context);
		expect(await app.runtime.getTask(compaction, context)).toMatchObject({
			owner: live?.run?.taskId,
			background: false,
			input: { reason: "threshold" },
		});
		await app.runtime.abortTask(compaction, context);
		expect((await app.runtime.waitForTask(compaction, context)).state.outcome.status).toBe("aborted");
		expect(await input.wait(context)).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: "Compaction was aborted",
		});
		await app.runtime.waitForIdle(context);
		expect(app.provider.state.callCount).toBe(0);
		expect((await app.runtime.snapshot(LiveDoc, app.conversation.id, context))?.compactionFailure).toBeUndefined();
		expect((await app.conversation.entries({}, 100, undefined, context)).items.filter(CompactionEntry.is)).toEqual([]);
		await app.conversation.configure({ compaction: { enabled: false } }, context);
		app.provider.setResponses([fauxAssistantMessage("The next turn can finish")]);
		const next = await app.conversation.submit({ type: "input", content: "Try again" }, context);
		expect(await next.wait(context)).toMatchObject({ status: "done" });
		expect(app.provider.state.callCount).toBe(1);
	} finally {
		await app.runtime.close(context);
	}
});
