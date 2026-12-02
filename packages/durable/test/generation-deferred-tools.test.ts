import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	defineTool,
	GenerationTask,
	Runtime,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	UserEntry,
	type GenerationCheckpoint,
} from "../src/index.ts";
import { createCompaction } from "../src/agents/compaction.ts";

test.each(["parallel", "sequential"] as const)(
	"a deferred answer executes its saved tool declarations in %s mode",
	async (toolExecution) => {
		const models = createModels(),
			provider = fauxProvider({ deferred: { pendingFetches: 1, pollAfterMs: 0 } }),
			registry = createRegistry();
		const entered = Promise.withResolvers<void>(),
			both = Promise.withResolvers<void>(),
			finish = Promise.withResolvers<void>(),
			calls: number[] = [];
		models.setProvider(provider.provider);
		registry.install({
			name: "operations",
			tools: [
				defineTool({
					name: "square",
					description: "Square an integer",
					parameters: Type.Object({ number: Type.Integer() }),
					async execute({ number }) {
						calls.push(number);
						if (number === 2) {
							entered.resolve();
							await finish.promise;
						}
						if (calls.length === 2) both.resolve();
						return { output: [{ type: "text", text: String(number * number) }] };
					},
				}),
			],
		});
		provider.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("square", { number: 2 }, { id: "first" }),
					fauxToolCall("square", { number: 3 }, { id: "second" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("The squares are 4 and 9"),
		]);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models, registry, settings: { compaction: { enabled: false }, stream: { deferred: true }, toolExecution } },
			context,
		);
		try {
			const conversation = await runtime.root(context, {
				agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
			});
			const input = await conversation.submit({ type: "input", content: "Square 2 and 3" }, context);
			await entered.promise;
			if (toolExecution === "parallel") await both.promise;
			else expect(calls).toEqual([2]);
			finish.resolve();
			expect(await input.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			expect(calls).toEqual([2, 3]);
			const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
			const results = entries.filter(ToolResultEntry.is).flatMap((entry) => entry.model ?? []);
			expect(results).toHaveLength(2);
			expect(results).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						role: "toolResult",
						toolCallId: "first",
						isError: false,
						content: [{ type: "text", text: "4" }],
					}),
					expect.objectContaining({
						role: "toolResult",
						toolCallId: "second",
						isError: false,
						content: [{ type: "text", text: "9" }],
					}),
				]),
			);
			expect(entries.filter(AssistantEntry.is).flatMap((entry) => entry.model ?? [])).toContainEqual(
				expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "The squares are 4 and 9" }] }),
			);
			expect(provider.state.callCount).toBe(2);
			expect(provider.state.deferredFetchCount).toBe(4);
			expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		} finally {
			finish.resolve();
			await runtime.close(context);
		}
	},
);

test.each(["request", "poll"] as const)("a saved %s retry retains its completed compaction marker", async (phase) => {
	const models = createModels(),
		provider = fauxProvider({ deferred: { pollAfterMs: 0 } }),
		registry = createRegistry();
	models.setProvider(provider.provider);
	provider.setResponses([fauxAssistantMessage("Recovered answer")]);
	const model = { provider: provider.provider.id, modelId: provider.getModel().id };
	const deferred =
		phase === "poll"
			? await models.streamSimple(provider.getModel(), { messages: [] }, { deferred: true }).result()
			: undefined;
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, now: () => 1000, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model } });
		const { task, compacted } = await conversation.commit(async (tx) => {
			const user = await tx.appendEntry(UserEntry, conversation.id, {
				model: [{ role: "user", content: "Resume after compaction", timestamp: 0 }],
			});
			const compacted = await createCompaction(tx, conversation.id, { reason: "manual" });
			const checkpoint: GenerationCheckpoint = {
				phase: "retry",
				attempt: 1,
				until: 0,
				compacted,
				...(deferred?.deferred === undefined ? {} : { poll: { model, cutoff: user.id, handle: deferred.deferred } }),
			};
			const task = await tx.createTask(
				{ definition: { ...GenerationTask.definition, initial: () => checkpoint } },
				{},
				{ ownership: { kind: "conversation" } },
			);
			return { task, compacted };
		}, context);
		const seen: unknown[] = [];
		const watch = runtime.observeCommits({
			advance(commit) {
				for (const change of commit.changes)
					if (change.type === "task" && change.value.id === task) seen.push(change.value.state.checkpoint);
			},
			end() {},
		});
		try {
			runtime.resume();
			expect((await runtime.waitForTask(task, context)).state.outcome.status).toBe("completed");
			await runtime.waitForIdle(context);
			expect(seen).toContainEqual(expect.objectContaining({ phase, compacted }));
			const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
			expect(entries.filter(AssistantEntry.is).flatMap((entry) => entry.model ?? [])).toContainEqual(
				expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "Recovered answer" }] }),
			);
			expect(provider.state.callCount).toBe(1);
			expect(provider.state.deferredFetchCount).toBe(phase === "poll" ? 1 : 0);
		} finally {
			watch.detach();
		}
	} finally {
		await runtime.close(context);
	}
});
