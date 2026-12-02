import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineTask, GenerationTask, Runtime, hook, MemoryStorage } from "../src/index.ts";

test("a JavaScript hook task with a primitive initial checkpoint is reported without starting it", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		reports: unknown[] = [];
	models.setProvider(provider.provider);
	let runs = 0;
	const Review = defineTask<null, { phase: "review" }, null>({
		name: "invalid-initial-review",
		version: 1,
		initial: () => ({ phase: "review" }),
		phases: {
			async review() {
				runs++;
			},
		},
		async abort() {},
	});
	const invalid = { definition: { ...Review.definition, initial: () => false } } as unknown as typeof Review;
	registry.install({
		name: "reviewer",
		tasks: [invalid],
		hooks: [hook(GenerationTask, { onYield: () => ({ kind: "tasks", tasks: [{ task: invalid, input: null }] }) })],
	});
	provider.setResponses([fauxAssistantMessage("Answer remains available")]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, onReport: (report) => reports.push(report), settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		expect(
			await (await conversation.submit({ type: "input", content: "Answer with a reviewer" }, context)).wait(context),
		).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		expect(runs).toBe(0);
		expect(reports).toContainEqual(
			expect.objectContaining({
				error: expect.objectContaining({
					message: "Task invalid-initial-review starts at the unknown phase undefined",
				}),
			}),
		);
	} finally {
		await runtime.close(context);
	}
});
