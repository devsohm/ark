import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	createRegistry,
	defineExtension,
	defineTool,
	Runtime,
	hook,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
	type NestedToolExecutionResult,
} from "../src/index.ts";

test("empty and incomplete UTF-8 progress emits no preview until a complete character is available", async () => {
	const ready = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	registry.install(
		defineExtension({
			name: "unicode",
			tools: [
				defineTool({
					name: "stream",
					description: "Stream split UTF-8 output",
					parameters: Type.Object({}),
					async execute(_, api, ctx) {
						api.output("");
						api.output(new Uint8Array([0xf0]));
						ready.resolve();
						await release.promise;
						api.output(new Uint8Array([0x9f, 0x98, 0x80]));
						api.output("");
						await api.details({ finished: true }, ctx);
						return {};
					},
				}),
			],
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("stream", {}, { id: "stream-call" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Finished"),
	]);
	const storage = new MemoryStorage(),
		runtime = await Runtime.open(
			storage,
			{ models, registry, settings: { compaction: { enabled: false }, progress: { outputIntervalMs: 0 } } },
			context,
		),
		previews: string[] = [];
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		await conversation.commit(async (tx) => {
			await tx.doc(LiveDoc, conversation.id);
		}, context);
		const observed = await runtime.observeDoc(
			LiveDoc,
			conversation.id,
			{
				advance(frame) {
					if (frame.kind === "value")
						for (const slot of frame.value.tools ?? []) if (slot.output !== undefined) previews.push(slot.output);
				},
				end() {},
			},
			context,
		);
		if (observed === undefined) throw new Error("The live document was not available to observe");
		try {
			const receipt = await conversation.submit({ type: "input", content: "Stream one character" }, context);
			await ready.promise;
			expect(previews).toEqual([]);
			release.resolve();
			expect(await receipt.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			expect(previews).toContain("😀");
			expect(previews.every((value) => value === "😀")).toBe(true);
			const results = (await conversation.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is);
			expect(results).toHaveLength(1);
			expect(results[0]?.model?.[0]).toMatchObject({
				role: "toolResult",
				isError: false,
				content: [{ type: "text", text: "😀" }],
			});
		} finally {
			observed.detach();
		}
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test.each([false, true])(
	"a result hook can replace a result with an empty error without retained output or diagnostics, nested=%s",
	async (nested) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		models.setProvider(provider.provider);
		let received: NestedToolExecutionResult | undefined;
		const leaf = defineTool({
			name: "leaf",
			description: "Return a structured value",
			parameters: Type.Object({}),
			structuredOutputSchema: Type.Object({ n: Type.Number() }),
			async execute() {
				return { output: [{ type: "text" as const, text: "discarded" }], structuredOutput: { n: 1 } };
			},
		});
		const parent = defineTool({
			name: "parent",
			description: "Handle a nested error",
			parameters: Type.Object({}),
			async execute(_, api, ctx) {
				received = await api.executeTool("leaf", {}, ctx);
				return { output: [{ type: "text" as const, text: "nested error handled" }] };
			},
		});
		registry.install(
			defineExtension({
				name: "empty-error",
				tools: [leaf, parent],
				hooks: [
					hook(ToolTask, {
						afterTool(call) {
							if (call.name === "leaf") return { isError: true };
						},
					}),
				],
			}),
		);
		provider.setResponses([
			fauxAssistantMessage([fauxToolCall(nested ? "parent" : "leaf", {}, { id: "call" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Finished"),
		]);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models, registry, settings: { compaction: { enabled: false } } },
			context,
		);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			expect(
				await (await conversation.submit({ type: "input", content: "Run a tool" }, context)).wait(context),
			).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			const results = (await conversation.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is);
			expect(results).toHaveLength(1);
			expect(results[0]?.model?.[0]).toMatchObject({
				role: "toolResult",
				isError: !nested,
				content: nested ? [{ type: "text", text: "nested error handled" }] : [],
			});
			expect(results[0]?.data?.diagnostics).toEqual([]);
			if (nested) {
				expect(received?.isError).toBe(true);
				expect(received?.structuredOutput).toBeUndefined();
				expect(received?.diagnostics).toEqual([]);
			} else expect(received).toBeUndefined();
		} finally {
			await runtime.close(context);
		}
	},
);
