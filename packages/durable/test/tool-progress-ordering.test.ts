import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineTool, Runtime, LiveDoc, MemoryStorage } from "../src/index.ts";

test("a tool preview cannot cross a refused preceding durable write", async () => {
	const toolEntered = Promise.withResolvers<void>(),
		continueTool = Promise.withResolvers<void>(),
		previewQueued = Promise.withResolvers<void>(),
		writeEntered = Promise.withResolvers<void>(),
		releaseWrite = Promise.withResolvers<void>(),
		failure = new Error("The database refused the preceding tool write");
	class Storage extends MemoryStorage {
		armed = false;
		closes = 0;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			if (!this.armed) return super.commit(...args);
			this.armed = false;
			writeEntered.resolve();
			await releaseWrite.promise;
			return { kind: "refused", stored: 0, refused: failure };
		}
		override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
			this.closes++;
			await super.close(ctx);
		}
	}
	const storage = new Storage(),
		models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	let executions = 0;
	registry.install({
		name: "held-preview",
		tools: [
			defineTool({
				name: "preview",
				description: "Publish a tool preview after the test releases execution",
				parameters: Type.Object({}),
				async execute(_args, api, ctx) {
					executions++;
					toolEntered.resolve();
					await continueTool.promise;
					api.output("Uncommitted tool preview");
					const waiting = api.details({ step: 1 }, ctx);
					waiting.catch(() => {});
					previewQueued.resolve();
					await waiting;
					return { output: [{ type: "text", text: "Finished" }] };
				},
			}),
		],
	});
	provider.setResponses([fauxAssistantMessage([fauxToolCall("preview", {})], { stopReason: "toolUse" })]);
	const runtime = await Runtime.open(
		storage,
		{
			models,
			registry,
			settings: { compaction: { enabled: false }, progress: { outputIntervalMs: 0 } },
		},
		context,
	);
	let write: Promise<unknown> | undefined;
	const previews: unknown[] = [];
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		await conversation.submit({ type: "input", content: "Run the preview tool" }, context);
		await toolEntered.promise;
		const observation = await runtime.observeDoc(
			LiveDoc,
			conversation.id,
			{
				advance(frame) {
					if (frame.kind === "value")
						for (const slot of frame.value.tools ?? [])
							if (slot.output === "Uncommitted tool preview") previews.push(slot);
				},
				end() {},
			},
			context,
		);
		try {
			storage.armed = true;
			write = runtime.commit((tx) => tx.appendEntry(conversation.id, { kind: "pending-write" }), context);
			const rejected = expect(write).rejects.toBe(failure);
			await writeEntered.promise;
			continueTool.resolve();
			await previewQueued.promise;
			expect(previews).toEqual([]);
			releaseWrite.resolve();
			await rejected;
			expect(await runtime.closed).toEqual({ kind: "failed", error: failure });
			expect(previews).toEqual([]);
			expect(executions).toBe(1);
			expect(storage.closes).toBe(1);
		} finally {
			observation?.detach();
		}
	} finally {
		continueTool.resolve();
		releaseWrite.resolve();
		await Promise.allSettled([write]);
		await runtime.close(context);
	}
});
