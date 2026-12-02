import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	defineTool,
	Runtime,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
} from "../src/index.ts";
import type { ToolTaskCheckpoint } from "../src/agents/tool-execution.ts";

test("the final tool receipt acknowledges details still waiting behind the progress interval", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	const receipts: Promise<void>[] = [];
	registry.install({
		name: "final-progress",
		tools: [
			defineTool({
				name: "finish",
				description: "Finish pending progress",
				parameters: Type.Object({}),
				async execute(_input, api, ctx) {
					await api.details(null, ctx);
					const pending = api.details({ stage: 2 }, ctx);
					pending.catch(() => {});
					receipts.push(pending);
					return { output: [{ type: "text", text: "Saved the final result" }] };
				},
			}),
		],
	});
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("finish", {}, { id: "finish-call" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Done"),
	]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, settings: { compaction: { enabled: false }, progress: { outputIntervalMs: 60_000 } } },
		context,
	);
	try {
		const root = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		expect(
			await (await root.submit({ type: "input", content: "Finish pending progress" }, context)).wait(context),
		).toMatchObject({ status: "done" });
		expect(receipts).toHaveLength(1);
		await expect(receipts[0]).resolves.toBeUndefined();
		const entries = (await root.entries({}, 10, undefined, context)).items.filter(ToolResultEntry.is);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.model?.[0]).toMatchObject({
			role: "toolResult",
			content: [{ type: "text", text: "Saved the final result" }],
		});
	} finally {
		await runtime.close(context);
	}
});

test("closing the host interrupts a cancellation handler through its cleanup context", async () => {
	const registry = createRegistry(),
		entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let cancellations = 0,
		cleanupAborted = false;
	registry.install({
		name: "cancel-on-close",
		tools: [
			defineTool({
				name: "external",
				description: "Cancel an external operation",
				parameters: Type.Object({}),
				replay: "safe",
				async execute() {
					throw new Error("A saved parked operation must be cancelled");
				},
				async cancel(_input, _api, ctx) {
					cancellations++;
					ctx.abortSignal?.addEventListener(
						"abort",
						() => {
							cleanupAborted = true;
						},
						{ once: true },
					);
					entered.resolve();
					await awaitWithContext(release.promise, ctx);
				},
			}),
		],
	});
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const root = await runtime.root(context),
			id = await root.commit(async (tx) => {
				const assistant = await tx.appendEntry(AssistantEntry, root.id, {
					model: [
						fauxAssistantMessage([fauxToolCall("external", {}, { id: "external-call" })], { stopReason: "toolUse" }),
					],
				});
				const checkpoint: ToolTaskCheckpoint = {
					phase: "parked",
					arguments: {},
					replay: "safe",
					checkpoint: { ticket: "pending" },
				};
				return tx.createTask(
					{ definition: { ...ToolTask.definition, initial: () => checkpoint } },
					{ kind: "model", assistant: assistant.id, callId: "external-call" },
					{ ownership: { kind: "conversation" } },
				);
			}, context);
		await runtime.abortTask(id, context);
		runtime.resume();
		await entered.promise;
		await runtime.close(context);
		expect(await runtime.closed).toEqual({ kind: "closed" });
		expect(cancellations).toBe(1);
		await vi.waitFor(() => expect(cleanupAborted).toBe(true));
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});
