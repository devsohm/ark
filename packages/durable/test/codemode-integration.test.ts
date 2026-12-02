import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@ark/ai";
import { InlineCodemodeSandbox, loadQuickJSWasm } from "@ark/codemode";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { Type } from "typebox";
import { createCodemodeExtension, type CodemodeToolOptions } from "../src/codemode/index.ts";
import {
	createRegistry,
	defineTool,
	Runtime,
	MemoryStorage,
	ToolResultEntry,
	type ToolRegistration,
	type Extension,
} from "../src/index.ts";

async function fixture(
	tools: readonly ToolRegistration[],
	options: Pick<CodemodeToolOptions, "globals"> = {},
	extensions: readonly Extension[] = [],
) {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	const sandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() });
	registry.install(createCodemodeExtension({ sandbox, models: false, ...options }));
	for (const extension of extensions) registry.install(extension);
	registry.install({ name: "fixtures", tools });
	const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);
	const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
	let sequence = 0;
	return {
		async run(code: string) {
			const id = `script-${++sequence}`;
			provider.setResponses([
				fauxAssistantMessage([fauxToolCall("codemode", { code }, { id })], { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			expect(
				(await (await conversation.submit({ type: "input", content: "Run the script" }, context)).wait(context)).status,
			).toBe("done");
			const entries = await conversation.entries({}, 100, undefined, context);
			const message = entries.items
				.filter(ToolResultEntry.is)
				.flatMap((entry) => entry.model ?? [])
				.find((item) => item.role === "toolResult" && item.toolCallId === id);
			if (message?.role !== "toolResult") throw new Error("Missing script result");
			expect(message.isError, JSON.stringify(message.content)).toBe(false);
			const body = message.content[1];
			if (body?.type !== "text") throw new Error("Missing script output");
			const value: unknown = JSON.parse(body.text);
			return { value, details: message.details, message };
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
			await sandbox.close();
		},
	};
}
const parameters = Type.Object({});

test("a shortened nested text result warns the model without changing the script's value", async () => {
	await using app = await fixture([
		defineTool({
			name: "long_text",
			description: "Read a long text",
			parameters,
			outputLimits: { maxLines: 1 },
			execute: async () => ({
				output: [{ type: "text", text: "alpha\nbeta" }],
				diagnostics: [{ severity: "info", code: "full_output", message: "Saved output: /tmp/long-text.txt" }],
			}),
		}),
	]);
	const result = await app.run(
		'const value=await tools.long_text(); return {length:value.length,notice:value.includes("Saved output")};',
	);
	expect(result.value).toEqual({ length: 6, notice: false });
	const text = result.message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
	expect(text).toContain("[warn] tools.long_text: Output truncated");
	expect(text).toContain("Saved output: /tmp/long-text.txt");
});

test("a shortened preview does not warn when the nested tool supplies a complete structured value", async () => {
	await using app = await fixture([
		defineTool({
			name: "complete",
			description: "Return a complete value",
			parameters,
			structuredOutputSchema: Type.Number(),
			outputLimits: { maxLines: 1 },
			execute: async () => ({ output: [{ type: "text", text: "alpha\nbeta" }], structuredOutput: 42 }),
		}),
	]);
	const result = await app.run("return await tools.complete();");
	expect(result.value).toBe(42);
	expect(result.message.content).not.toEqual(
		expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("[warn]") })]),
	);
});

test("nested truncation notices stay bounded and follow call order rather than completion order", async () => {
	const gates = Array.from({ length: 8 }, () => Promise.withResolvers<void>());
	const entered: number[] = [];
	const finished: number[] = [];
	await using app = await fixture([
		defineTool({
			name: "read.chunk",
			description: "Read one partial chunk",
			parameters: Type.Object({ index: Type.Integer() }),
			async execute({ index }) {
				entered.push(index);
				await gates[index]!.promise;
				finished.push(index);
				return {
					output: [{ type: "text" as const, text: "piece" }],
					diagnostics: [
						{ severity: "info" as const, code: "truncated", message: `partial-${index}: ${"x".repeat(3000)}` },
						...(index === 1
							? []
							: [{ severity: "info" as const, code: "full_output", message: `spill-${index}: ${"y".repeat(3000)}` }]),
					],
				};
			},
		}),
	]);
	const running = app.run(
		"return (await Promise.all(Array.from({length:8},(_,index)=>tools.read_chunk({index})))).length;",
	);
	try {
		await expect.poll(() => entered.length).toBe(8);
		for (let index = 7; index >= 0; index--) {
			gates[index]!.resolve();
			await expect.poll(() => finished.includes(index)).toBe(true);
		}
		const result = await running;
		expect(result.value).toBe(8);
		const text = result.message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
		expect(text.match(/\[warn\] tools\.read_chunk:/g)).toHaveLength(5);
		expect([...text.matchAll(/partial-(\d):/g)].map((match) => Number(match[1]))).toEqual([0, 1, 2, 3, 4]);
		expect(text).toContain("[warn] Additional nested calls with truncated output: 3.");
		expect(text).not.toContain("spill-1:");
		expect(text.length).toBeLessThan(21000);
	} finally {
		for (const gate of gates) gate.resolve();
		await running;
	}
});

test("code discovery uses extension namespaces, including one waiting for its tools", async () => {
	const tools = ["repo.read", "repo.write", "repo.deep.read", "plain"].map((name) =>
		defineTool({ name, description: "Repository operation", parameters, execute: async () => ({ output: [] }) }),
	);
	await using app = await fixture(tools, {}, [
		{
			name: "repo",
			tools: tools.slice(0, 2),
			namespace: { name: "Repo-tools", description: "Repository utilities", instructions: "Use relative paths" },
		},
		{ name: "nested", tools: tools.slice(2, 3), namespace: { name: "Deep", description: "Nested repository tools" } },
		{ name: "queued", namespace: { name: "Queued", description: "Waiting for connection" } },
	]);
	const result = await app.run(
		`return { parent: await describeNamespace("Repo_tools"), deep: await describeNamespace("Deep"), empty: await describeNamespace("Queued"), missing: (await describeNamespace("absent")) ?? null, tools: (await searchTools("Repository", { namespace: "Repo-tools", limit: 8 })).map(tool=>tool.name).sort(), instructions: (await searchTools("relative paths")).map(tool=>tool.name).sort(), plain: (await searchTools("Repository", { namespace: "absent" })).length, description: await describeTool("repo_read") };`,
	);
	expect(result.value).toMatchObject({
		parent: {
			name: "Repo-tools",
			description: "Repository utilities",
			instructions: "Use relative paths",
			tools: ["repo_read", "repo_write"],
		},
		deep: { name: "Deep", tools: ["repo_deep_read"] },
		empty: { name: "Queued", description: "Waiting for connection", tools: [] },
		missing: null,
		tools: ["repo_read", "repo_write"],
		instructions: ["repo_read", "repo_write"],
		plain: 0,
		description: expect.stringContaining("Repository operation"),
	});
});

test("discovery validates names and options while a later valid call remains usable", async () => {
	await using app = await fixture([]);
	for (const [expression, message] of [
		["describeTool(1)", "expects a tool name"],
		["describeNamespace(null)", "expects a namespace name"],
		["searchTools(null)", "expects a query string"],
		["searchTools('x', {limit: 0})", "limit must be a positive integer"],
		["searchTools('x', {limit: -1})", "limit must be a positive integer"],
		["searchTools('x', {limit: 1.5})", "limit must be a positive integer"],
		["searchTools('x', {limit: '2'})", "limit must be a positive integer"],
		["searchTools('x', {namespace: 2})", "namespace must be a string"],
	]) {
		const result = await app.run(
			`try { await ${expression}; return "no error"; } catch(error) { return {message: error.message, later: (await describeTool("absent")) ?? null}; }`,
		);
		expect(result.value).toEqual({ message: expect.stringContaining(message), later: null });
	}
});

test("ordinary nested calls expose text content while structured errors remain inspectable values", async () => {
	const ordinary = defineTool({
		name: "ordinary",
		description: "Text result",
		parameters,
		execute: async () => ({
			output: [
				{ type: "text" as const, text: "first" },
				{ type: "image" as const, data: "AA==", mimeType: "image/png" },
				{ type: "text" as const, text: "second" },
			],
		}),
	});
	const structured = defineTool({
		name: "structured",
		description: "Structured result",
		parameters,
		structuredOutputSchema: Type.Object({ count: Type.Number() }),
		execute: async () => ({
			isError: true,
			structuredOutput: { count: 7 },
			diagnostics: [
				{ severity: "warn" as const, code: "hint", message: "not an error" },
				{ severity: "error" as const, code: "first", message: "first error" },
				{ severity: "error" as const, code: "second", message: "second error" },
			],
		}),
	});
	await using app = await fixture([ordinary, structured]);
	const result = await app.run("return { text: await tools.ordinary(), object: await tools.structured() };");
	expect(result.value).toEqual({ text: "first\nsecond", object: { count: 7 } });
	expect(result.details).toMatchObject({
		calls: [
			{ name: "ordinary", status: "ok" },
			{ name: "structured", status: "error", error: "first error\nsecond error" },
		],
	});
});

test("nested failures prefer text output, then error diagnostics, then an actionable fallback", async () => {
	const tools = [
		defineTool({
			name: "with_text",
			description: "Text failure",
			parameters,
			execute: async () => ({
				isError: true,
				output: [{ type: "text" as const, text: "visible failure" }],
				diagnostics: [{ severity: "error" as const, code: "detail", message: "diagnostic failure" }],
			}),
		}),
		defineTool({
			name: "with_diagnostic",
			description: "Diagnostic failure",
			parameters,
			execute: async () => ({
				isError: true,
				diagnostics: [
					{ severity: "warn" as const, code: "hint", message: "warning" },
					{ severity: "error" as const, code: "detail", message: "diagnostic failure" },
				],
			}),
		}),
		defineTool({
			name: "without_detail",
			description: "Empty failure",
			parameters,
			execute: async () => ({ isError: true }),
		}),
	];
	await using app = await fixture(tools);
	const result = await app.run(
		'const errors=[]; for(const name of ["with_text","with_diagnostic","without_detail"]) { try { await tools[name](); } catch(error) { errors.push(error.message); } } return errors;',
	);
	expect(result.value).toEqual(["visible failure", "diagnostic failure", "Tool without_detail failed"]);
	expect(result.details).toMatchObject({ calls: tools.map((tool) => ({ name: tool.name, status: "error" })) });
});

test("custom globals receive ordinary and spread arguments and failed globals do not create tool cards", async () => {
	const received: unknown[] = [];
	await using app = await fixture([], {
		globals: [
			{
				name: "host.echo",
				async execute(args) {
					received.push(args);
					return "ordinary";
				},
			},
			{
				name: "host.spread",
				spread: true,
				async execute(args) {
					received.push(args);
					return "spread";
				},
			},
			{
				name: "host.fail",
				async execute() {
					throw new Error("Global unavailable");
				},
			},
		],
	});
	const result = await app.run(
		'let failure; try { await host.fail(); } catch(error) { failure=error.message; } return { ordinary: await host.echo({n:7}), spread: await host.spread(1,"two",null), failure };',
	);
	expect(result.value).toEqual({ ordinary: "ordinary", spread: "spread", failure: "Global unavailable" });
	expect(received).toEqual([{ n: 7 }, [1, "two", null]]);
	expect(result.details).toEqual({ calls: [] });
});
