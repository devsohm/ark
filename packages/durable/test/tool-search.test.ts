import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineExtension, defineTool, Runtime, MemoryStorage, ToolResultEntry } from "../src/index.ts";
import { createToolSearchExtension } from "../src/tool-search/index.ts";

test("one search exposes all matching deferred tools and reports their names in the saved result", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		storage = new MemoryStorage();
	models.setProvider(provider.provider);
	registry.install(createToolSearchExtension());
	registry.install(
		defineExtension({
			name: "inventory",
			tools: ["inventory_list", "inventory_count"].map((name) =>
				defineTool({
					name,
					description: "Inspect inventory records",
					deferred: true,
					parameters: Type.Object({}),
					async execute() {
						return { output: [] };
					},
				}),
			),
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("tool_search", { query: "inventory" }, { id: "find-inventory" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Both inventory tools are available"),
	]);
	const runtime = await Runtime.open(storage, { models, registry }, context);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		await (await conversation.submit({ type: "input", content: "Find inventory tools" }, context)).wait(context);
		expect((await conversation.agent(context)).tools.map((tool) => tool.name).sort()).toEqual([
			"inventory_count",
			"inventory_list",
			"tool_search",
		]);
		const entries = await storage.scanEntries({ conversationId: conversation.id }, 100, undefined, context);
		const result = entries.items
			.filter(ToolResultEntry.is)
			.flatMap((entry) => entry.model ?? [])
			.find((message) => message.role === "toolResult" && message.toolCallId === "find-inventory");
		expect(result).toMatchObject({
			role: "toolResult",
			isError: false,
			content: [{ type: "text", text: expect.stringContaining("Loaded 2 tools.") }],
		});
		if (result?.role !== "toolResult") throw new Error("Expected the saved search result");
		for (const name of ["inventory_list", "inventory_count"])
			expect(result.content).toEqual([
				{ type: "text", text: expect.stringContaining(`- ${name}: Inspect inventory records`) },
			]);
	} finally {
		await runtime.close(context);
	}
});

test.each([
	["zebrakey", true],
	["unusedsecret", false],
] as const)("deferred search follows reachable recursive definitions for %s", async (query, found) => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	registry.install(createToolSearchExtension());
	registry.install(
		defineExtension({
			name: "records",
			tools: [
				defineTool({
					name: "lookup",
					description: "Find a record",
					deferred: true,
					parameters: Type.Object(
						{ input: Type.Ref("#/$defs/Node") },
						{
							$defs: {
								Node: { type: "object", properties: { zebrakey: { type: "string" }, next: { $ref: "#/$defs/Node" } } },
								Unused: { type: "object", properties: { unusedsecret: { type: "string" } } },
							},
						},
					),
					async execute() {
						return { output: [] };
					},
				}),
			],
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("tool_search", { query }, { id: "discover" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		expect(
			(await (await conversation.submit({ type: "input", content: "Find the matching tool" }, context)).wait(context))
				.status,
		).toBe("done");
		expect((await conversation.agent(context)).tools.some((tool) => tool.name === "lookup")).toBe(found);
	} finally {
		await runtime.close(context);
	}
});

test.each([
	{ query: " \t ", error: "query must not be empty" },
	{ query: "records", limit: 0, error: "limit must be a positive integer" },
	{ query: "records", limit: -2, error: "limit must be a positive integer" },
	{ query: "records", limit: 1.5, error: "limit must be a positive integer" },
])(
	"invalid deferred search reports its error without loading tools: $query / $limit",
	async ({ query, limit, error }) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry(),
			storage = new MemoryStorage();
		models.setProvider(provider.provider);
		registry.install(createToolSearchExtension());
		provider.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query, ...(limit === undefined ? {} : { limit }) })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("The search could not run"),
		]);
		const runtime = await Runtime.open(storage, { models, registry }, context);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			await (await conversation.submit({ type: "input", content: "Find a tool" }, context)).wait(context);
			const entries = await storage.scanEntries({ conversationId: conversation.id }, 100, undefined, context);
			expect(entries.items.filter(ToolResultEntry.is).map((entry) => entry.model?.[0])).toEqual([
				expect.objectContaining({
					role: "toolResult",
					isError: true,
					content: [{ type: "text", text: expect.stringContaining(error) }],
				}),
			]);
			expect((await conversation.agent(context)).tools.map((tool) => tool.name)).toEqual(["tool_search"]);
		} finally {
			await runtime.close(context);
		}
	},
);

test.each(
	["anyOf", "oneOf", "allOf"].flatMap((composition) =>
		["zirconium", "sapphire"].map((query) => ({ composition, query })),
	),
)("deferred search finds $query inside array items and $composition alternatives", async ({ composition, query }) => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	registry.install(createToolSearchExtension());
	registry.install(
		defineExtension({
			name: "records",
			tools: [
				defineTool({
					name: "inspect",
					description: " ",
					deferred: true,
					parameters: Type.Object({
						values: Type.Array(Type.String({ description: "zirconium" })),
						choice: Type.Unknown({
							[composition]: [{ type: "string", description: "sapphire" }],
						}),
					}),
					async execute() {
						return { output: [] };
					},
				}),
			],
		}),
	);
	const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);
	try {
		provider.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query, limit: 1 })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Found"),
		]);
		const conversation = await runtime.root(context, {
			agent: { model: { provider: "faux", modelId: "faux-1" } },
		});
		expect((await conversation.agent(context)).deferred.map((tool) => tool.name)).toEqual(["inspect"]);
		await (await conversation.submit({ type: "input", content: "Discover the tool" }, context)).wait(context);
		expect((await conversation.agent(context)).tools.map((tool) => tool.name)).toEqual(["tool_search", "inspect"]);
	} finally {
		await runtime.close(context);
	}
});
