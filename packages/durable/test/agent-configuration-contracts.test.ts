import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { Type } from "typebox";
import {
	AgentDoc,
	createRegistry,
	defineTool,
	Runtime,
	MemoryStorage,
	type AgentChange,
	type AgentState,
} from "../src/index.ts";

const plain = defineTool({
	name: "plain",
	description: "Read a value",
	parameters: Type.Object({}),
	execute: async () => ({ output: [] }),
});
const late = defineTool({ ...plain, name: "late", deferred: true });
const hidden = defineTool({ ...plain, name: "hidden", deferred: true });
const primary = { name: "primary", tools: [plain] };
const secondary = { name: "secondary", tools: [late] };

test("configuration replaces whole selection fields, preserves omitted values, and clears nullable fields", async () => {
	const registry = createRegistry();
	registry.install(primary);
	registry.install(secondary);
	const runtime = await Runtime.open(new MemoryStorage(), { registry, models: createModels() }, context);
	try {
		const conversation = await runtime.root(context);
		await conversation.configure(
			{
				model: { provider: "local", modelId: "chosen" },
				thinkingLevel: "high",
				extensions: [primary, secondary],
				tools: [plain, late],
				modelTools: [late],
				instructions: "Inspect before changing files.",
				cwd: "/project",
				maxTurns: 4,
				compaction: { enabled: false },
			},
			context,
		);
		const original = await runtime.snapshot(AgentDoc, conversation.id, context);
		expect(original).toEqual({
			model: { provider: "local", modelId: "chosen" },
			thinkingLevel: "high",
			extensions: ["primary", "secondary"],
			tools: ["plain", "late"],
			modelTools: ["late"],
			instructions: "Inspect before changing files.",
			cwd: "/project",
			maxTurns: 4,
			compaction: { enabled: false },
		});
		await conversation.configure({ thinkingLevel: undefined, maxTurns: undefined }, context);
		expect(await runtime.snapshot(AgentDoc, conversation.id, context)).toEqual(original);
		await conversation.configure(
			{
				extensions: { remove: [primary] },
				tools: { remove: [plain] },
				modelTools: { add: [late] },
			},
			context,
		);
		expect(await runtime.snapshot(AgentDoc, conversation.id, context)).toMatchObject({
			extensions: { remove: ["primary"] },
			tools: { remove: ["plain"] },
			modelTools: { add: ["late"] },
		});
		expect((await conversation.agent(context)).tools.map((tool) => tool.name)).toEqual(["late"]);
		await conversation.configure({ extensions: { add: [secondary] }, modelTools: { remove: [late] } }, context);
		expect(await runtime.snapshot(AgentDoc, conversation.id, context)).toMatchObject({
			extensions: { add: ["secondary"] },
			modelTools: { remove: ["late"] },
		});
		await conversation.configure({ extensions: {}, modelTools: {} }, context);
		expect(await runtime.snapshot(AgentDoc, conversation.id, context)).toMatchObject({
			extensions: {},
			modelTools: {},
		});
		await conversation.configure(
			{
				model: null,
				thinkingLevel: null,
				extensions: null,
				tools: null,
				modelTools: null,
				instructions: null,
				cwd: null,
				maxTurns: null,
				compaction: null,
			},
			context,
		);
		expect(await runtime.snapshot(AgentDoc, conversation.id, context)).toEqual({});
		expect(await conversation.agent(context)).toMatchObject({ thinkingLevel: "off", tools: [plain] });
	} finally {
		await runtime.close(context);
	}
});

test("invalid turn limits roll back other changes in the same configuration transaction", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ registry: createRegistry(), models: createModels() },
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { instructions: "Keep this", maxTurns: 3 } });
		for (const maxTurns of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
			await expect(conversation.configure({ instructions: "Must roll back", maxTurns }, context)).rejects.toThrow(
				RangeError,
			);
			expect(await runtime.snapshot(AgentDoc, conversation.id, context)).toEqual({
				instructions: "Keep this",
				maxTurns: 3,
			});
		}
		await conversation.configure({ maxTurns: 1 }, context);
		expect((await conversation.agent(context)).maxTurns).toBe(1);
	} finally {
		await runtime.close(context);
	}
});

const grow = defineTool({
	name: "grow",
	description: "Make tools available for the next model request",
	parameters: Type.Object({}),
	execute: async () => ({
		output: [],
		control: { addTools: ["late", "plain", "ghost", "late"] },
	}),
});
test.each([
	{
		label: "explicit ordered selections",
		change: { tools: [grow, plain], modelTools: [grow] },
		expected: { tools: ["grow", "plain", "late", "ghost"], modelTools: ["grow", "late", "plain", "ghost"] },
	},
	{
		label: "disabled tools",
		change: { tools: { remove: [plain, late] }, modelTools: { remove: [plain, late], add: [plain] } },
		expected: { tools: { remove: [] }, modelTools: { add: ["plain", "late", "ghost"] } },
	},
	{
		label: "partially disabled tools",
		change: { tools: { remove: [plain, late, hidden] }, modelTools: { remove: [plain, late, hidden] } },
		expected: { tools: { remove: ["hidden"] }, modelTools: { remove: ["hidden"], add: ["late", "plain", "ghost"] } },
	},
	{
		label: "default tool availability",
		change: {},
		expected: { modelTools: { add: ["late", "plain", "ghost"] } },
	},
] satisfies { label: string; change: AgentChange; expected: Partial<AgentState> }[])(
	"a tool round loads names without duplicates or discarding unrelated exclusions: $label",
	async ({ change, expected }) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		models.setProvider(provider.provider);
		registry.install({ name: "available", tools: [grow, plain, late, hidden] });
		const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);
		try {
			const conversation = await runtime.root(context, {
				agent: { model: { provider: "faux", modelId: "faux-1" }, ...change },
			});
			provider.setResponses([
				fauxAssistantMessage([fauxToolCall("grow", {})], { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			expect(
				(await (await conversation.submit({ type: "input", content: "Load the tools" }, context)).wait(context)).status,
			).toBe("done");
			expect(await runtime.snapshot(AgentDoc, conversation.id, context)).toEqual({
				model: { provider: "faux", modelId: "faux-1" },
				...expected,
			});
			expect((await conversation.agent(context)).tools.map((tool) => tool.name)).toEqual(
				expect.arrayContaining(["plain", "late"]),
			);
			registry.install({ name: "reconnected", tools: [{ ...plain, name: "ghost", deferred: true }] });
			expect((await conversation.agent(context)).tools.map((tool) => tool.name)).toContain("ghost");
		} finally {
			await runtime.close(context);
		}
	},
);
