import {
	createAssistantMessageEventStream,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	type Usage,
} from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, Runtime, MemoryStorage, UsageDoc } from "../src/index.ts";

test("usage counters first reported on a later response are added to conversation and session totals", async () => {
	const models = createModels();
	const provider = fauxProvider();
	const unit: Usage = {
		input: 3,
		output: 2,
		cacheRead: 1,
		cacheWrite: 4,
		totalTokens: 10,
		cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 },
	};
	const detailed: Usage = { ...unit, cacheWrite1h: 7, reasoning: 5, imageOutput: 1 };
	let requests = 0;
	models.setProvider({
		...provider.provider,
		streamSimple() {
			const usage = requests++ === 0 ? unit : detailed;
			const message = { ...fauxAssistantMessage("Completed"), usage };
			const stream = createAssistantMessageEventStream();
			stream.push({ type: "done", reason: "stop", message });
			return stream;
		},
	});
	const runtime = await Runtime.open(new MemoryStorage(), { models, registry: createRegistry() }, context);
	try {
		const agent = { model: { provider: "faux", modelId: "faux-1" } };
		const first = await runtime.root(context, { agent });
		const second = await runtime.createConversation({ ownership: { kind: "ownerless" }, agent }, context);
		expect((await (await first.submit({ type: "input", content: "First" }, context)).wait(context)).status).toBe(
			"done",
		);
		expect((await (await second.submit({ type: "input", content: "Second" }, context)).wait(context)).status).toBe(
			"done",
		);
		const pair: Usage = {
			input: 6,
			output: 4,
			cacheRead: 2,
			cacheWrite: 8,
			totalTokens: 20,
			cacheWrite1h: 7,
			reasoning: 5,
			imageOutput: 1,
			cost: { input: 2, output: 4, cacheRead: 6, cacheWrite: 8, total: 20 },
		};
		expect(await runtime.usage(context)).toEqual({ models: { "faux/faux-1": pair }, tools: {} });
		expect((await (await first.submit({ type: "input", content: "Third" }, context)).wait(context)).status).toBe(
			"done",
		);
		expect(await runtime.snapshot(UsageDoc, first.id, context)).toEqual({ models: { "faux/faux-1": pair }, tools: {} });
		expect(await runtime.usage(context)).toEqual({
			models: {
				"faux/faux-1": {
					input: 9,
					output: 6,
					cacheRead: 3,
					cacheWrite: 12,
					totalTokens: 30,
					cacheWrite1h: 14,
					reasoning: 10,
					imageOutput: 2,
					cost: { input: 3, output: 6, cacheRead: 9, cacheWrite: 12, total: 30 },
				},
			},
			tools: {},
		});
		expect(requests).toBe(3);
	} finally {
		await runtime.close(context);
	}
});
