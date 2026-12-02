import { expect, it } from "vitest";
import { Type } from "typebox";
import { applyCatalogMetadata } from "../catalog/metadata.ts";
import { streamSimple } from "../src/api/openai/completions.ts";
import { getBuiltinModel } from "../src/providers/all.ts";
import { fauxAssistantMessage } from "../src/providers/faux.ts";
import type { Model, TranscriptContext } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

function completed(): Response {
	return new Response(
		'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
		{ headers: { "content-type": "text/event-stream" } },
	);
}

it.each([
	{ provider: "groq", id: "openai/gpt-oss-20b", strict: false },
	{ provider: "deepseek", id: "deepseek-v4-pro", strict: true },
] as const)("$provider keeps optional tool parameters consistent with its strictness capability", async (entry) => {
	const model =
		entry.provider === "groq"
			? getBuiltinModel("groq", "openai/gpt-oss-20b")
			: getBuiltinModel("deepseek", "deepseek-v4-pro");
	let payload: unknown;
	const result = await streamSimple(
		model,
		normalizeContext({
			messages: [
				{
					role: "system",
					content: "Use the tool",
					timestamp: 0,
					toolsAdded: [
						{
							name: "lookup",
							description: "Look up an item",
							parameters: Type.Object({ key: Type.String(), label: Type.Optional(Type.String()) }),
							constrainedSampling: { type: "json_schema", strict: "prefer" },
						},
					],
				},
				{ role: "user", content: "Find the item", timestamp: 1 },
			],
		}),
		{
			apiKey: "offline",
			fetch: async (_input, init) => {
				payload = JSON.parse(String(init?.body));
				return completed();
			},
		},
	).result();
	expect(result.stopReason).toBe("stop");
	expect(payload).toMatchObject({
		tools: [
			{
				function: {
					parameters: {
						required: entry.strict ? ["key", "label"] : ["key"],
					},
				},
			},
		],
	});
	if (entry.strict) expect(payload).toHaveProperty("tools.0.function.strict", true);
	else expect(payload).not.toHaveProperty("tools.0.function.strict");
});

it.each(["deepseek-flash", "deepseek-v4-pro"] as const)(
	"%s sends later system instructions in its supported position",
	async (id) => {
		let payload: unknown;
		const transcript: TranscriptContext = normalizeContext({
			messages: [
				{ role: "system", content: "Initial policy", timestamp: 0 },
				{ role: "user", content: "First request", timestamp: 1 },
				fauxAssistantMessage([{ type: "text", text: "First answer" }]),
				{ role: "system", content: "Updated policy", timestamp: 2 },
				{ role: "user", content: "Next request", timestamp: 3 },
			],
		});
		await streamSimple(getBuiltinModel("deepseek", id), transcript, {
			apiKey: "offline",
			fetch: async (_input, init) => {
				payload = JSON.parse(String(init?.body));
				return completed();
			},
		}).result();
		expect(payload).toMatchObject({
			messages:
				id === "deepseek-flash"
					? [
							{ role: "system", content: "Initial policy" },
							{ role: "user" },
							{ role: "assistant" },
							{ role: "system", content: "Updated policy" },
							{ role: "user" },
						]
					: [
							{ role: "system", content: "Initial policy\n\nUpdated policy" },
							{ role: "user" },
							{ role: "assistant" },
							{ role: "user" },
						],
		});
	},
);

it("catalog metadata retains the same provider capabilities when models are regenerated", () => {
	const groq: Model<"openai-completions"> = { ...getBuiltinModel("groq", "openai/gpt-oss-20b"), compat: undefined };
	applyCatalogMetadata(groq);
	expect(groq.compat?.supportsStrictMode).toBe(false);
	for (const id of ["deepseek-flash", "deepseek-v4-pro"] as const) {
		const model: Model<"openai-completions"> = { ...getBuiltinModel("deepseek", id), compat: undefined };
		applyCatalogMetadata(model);
		expect(model.compat?.supportsMidConvoSystemMessages === true).toBe(id === "deepseek-flash");
	}
});
