import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type Message } from "@ark/ai";
import { getCurrentTools } from "@ark/ai/utils/transcript";
import { InlineCodemodeSandbox, loadQuickJSWasm } from "@ark/codemode";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { Type } from "typebox";
import { CodemodeStoreDoc, createCodemodeExtension } from "../src/codemode/index.ts";
import { CompactionEntry, createRegistry, defineTool, Runtime, MemoryStorage, ToolResultEntry } from "../src/index.ts";
function messageText(message: Message): string {
	return typeof message.content === "string"
		? message.content
		: message.content
				.flatMap((part) => ("text" in part && typeof part.text === "string" ? [part.text] : []))
				.join("\n");
}
const headings = [
	"## Goal",
	"## Constraints & Preferences",
	"## Progress",
	"### Done",
	"### In Progress",
	"### Blocked",
	"## Key Decisions",
	"## Next Steps",
	"## Critical Context",
];
const summary =
	"## Goal\nShip CSV export.\n\n## Constraints & Preferences\n- Use SQLite.\n\n## Progress\n### Done\n- [x] Inspected /project/src/export.ts.\n### In Progress\n- [ ] Complete exportRows().\n### Blocked\n- E_LIMIT: read denied.\n\n## Key Decisions\n- Keep SQL storage.\n\n## Next Steps\n1. Resolve the read failure.\n\n## Critical Context\n- exportRows() in /project/src/export.ts.";

test.each([false, true])(
	"compaction requests a continuation note and retains history, previous summary=%s",
	async (previousSummary) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		models.setProvider(provider.provider);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{
				models,
				registry,
				settings: { compaction: { enabled: false, reserveTokens: 1000, keepRecentTokens: 250, backgroundTokens: 0 } },
			},
			context,
		);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			async function turn(index: number) {
				provider.setResponses([
					fauxAssistantMessage(`Inspection ${index}. ` + "saved detail ".repeat(160), { timestamp: 0 }),
				]);
				const submission = await conversation.submit(
					{
						type: "input",
						content:
							`Ship CSV export. Use SQLite. Inspect /project/src/export.ts and exportRows(). E_LIMIT: read denied. Turn ${index}. ` +
							"source notes ".repeat(160),
					},
					context,
				);
				expect((await submission.wait(context)).status).toBe("done");
			}
			async function compact(instructions: string | undefined) {
				const task = await runtime.waitForTask(await conversation.compact(instructions, context), context);
				if (task.state.outcome.status !== "completed" || task.state.outcome.result.submissionId === undefined)
					throw new Error("No completed compaction placement");
				expect(
					(await (await runtime.submission(task.state.outcome.result.submissionId, context))?.wait(context))?.status,
				).toBe("done");
			}
			await turn(1);
			await turn(2);
			if (previousSummary) {
				provider.setResponses([fauxAssistantMessage(summary, { timestamp: 0 })]);
				await compact(undefined);
				await turn(3);
			}
			const before = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
			let observed:
				| { system: string; user: string; maxTokens: number | undefined; cacheRetention: unknown }
				| undefined;
			provider.setResponses([
				(request, options) => {
					const system = request.messages.find((message) => message.role === "system"),
						user = request.messages.find((message) => message.role === "user");
					if (!system || !user) throw new Error("Missing model-visible compaction request");
					observed = {
						system: messageText(system),
						user: messageText(user),
						maxTokens: options?.maxTokens,
						cacheRetention: options?.cacheRetention,
					};
					return fauxAssistantMessage(summary, { timestamp: 0 });
				},
			]);
			await compact("Preserve the SQLite constraint and the exact read error.");
			if (!observed) throw new Error("The summarizer did not receive a request");
			const instruction = observed.user.slice(observed.user.lastIndexOf("</conversation>") + "</conversation>".length);
			expect(instruction.match(/^#{2,3} .+$/gm)).toEqual(headings);
			for (const marker of ["- [x]", "- [ ]", "- **"]) expect(instruction).toContain(marker);
			expect(observed).toMatchObject({ maxTokens: 800, cacheRetention: "none" });
			expect(observed.user).toContain("/project/src/export.ts");
			expect(observed.user).toContain("E_LIMIT: read denied");
			expect(observed.user).toContain("Additional focus: Preserve the SQLite constraint and the exact read error.");
			if (previousSummary) expect(observed.user).toContain(summary);
			const after = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
			expect(after.slice(0, before.length)).toEqual(before);
			const summaries = after.filter(CompactionEntry.is);
			expect(summaries).toHaveLength(previousSummary ? 2 : 1);
			expect(JSON.stringify((await conversation.context(context)).messages)).toContain(summary.split("\n")[1]);
		} finally {
			await runtime.close(context);
		}
	},
);

test.each([false, true])("Code Mode exposes working tools and discovery with model helpers=%s", async (enabled) => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	const sandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() });
	registry.install(createCodemodeExtension({ sandbox, models: enabled }));
	registry.install({
		name: "checks",
		namespace: { name: "checks", description: "Calculation tools" },
		tools: [
			defineTool({
				name: "twice",
				description: "Multiply a number by two",
				parameters: Type.Object({ value: Type.Number() }),
				execute: async ({ value }) => ({ output: [{ type: "text", text: String(value * 2) }] }),
			}),
			defineTool({
				name: "status",
				description: "Return an inspectable refusal",
				parameters: Type.Object({}),
				structuredOutputSchema: Type.Object({ allowed: Type.Boolean() }),
				execute: async () => ({ isError: true, structuredOutput: { allowed: false } }),
			}),
			defineTool({
				name: "failure",
				description: "Reject a call",
				parameters: Type.Object({}),
				execute: async () => ({ isError: true, output: [{ type: "text", text: "denied" }] }),
			}),
		],
	});
	const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		let description: string | undefined;
		const code = `// @options: {"max_output_tokens": 1000, "timeout_ms": 10000}
const declaration = await describeTool("twice");
const toolsFound = await searchTools("Multiply");
const namespace = await describeNamespace("checks");
let rejected; try { await tools.failure({}); } catch (error) { rejected = error.message; }
const value = await tools.twice({value: 6});
const status = await tools.status({});
store("number", Number(value));
text("intermediate"); console.log("visible");
return { value, status, rejected, saved: load("number"), described: declaration.includes("twice"), discovered: toolsFound.map(tool=>tool.name), namespace: namespace.name, available: ALL_TOOLS.some(tool=>tool.name==="twice"), catalog: ${enabled ? '(await models.getModelsOfType("chat")).map(model=>model.id)' : "[]"} };`;
		provider.setResponses([
			(request) => {
				const tool = getCurrentTools(request.messages).find((tool) => tool.name === "codemode");
				if (!tool) throw new Error("No model-visible Code Mode declaration");
				description = tool.description;
				return fauxAssistantMessage([fauxToolCall("codemode", { code }, { id: "script-run" })], {
					stopReason: "toolUse",
					timestamp: 0,
				});
			},
			fauxAssistantMessage("Completed", { timestamp: 0 }),
		]);
		expect(
			(
				await (
					await conversation.submit({ type: "input", content: "Calculate the result and record it" }, context)
				).wait(context)
			).status,
		).toBe("done");
		if (!description) throw new Error("Missing description");
		for (const token of [
			"QuickJS",
			"await",
			"return",
			"text(",
			"image(",
			"console.log",
			"store(",
			"load(",
			"searchTools(",
			"describeTool(",
			"describeNamespace(",
			"ALL_TOOLS",
			"max_output_tokens",
			"timeout_ms",
		])
			expect(description).toContain(token);
		expect(description.includes("models.classify")).toBe(enabled);
		const result = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items
			.filter(ToolResultEntry.is)
			.flatMap((entry) => entry.model ?? [])
			.find((message) => message.role === "toolResult" && message.toolCallId === "script-run");
		if (result?.role !== "toolResult") throw new Error("Missing script result");
		expect(result.isError).toBe(false);
		expect(await runtime.snapshot(CodemodeStoreDoc, conversation.id, context)).toEqual({ values: { number: 12 } });
		const output = result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
		const returned = output.split("\n").find((line) => line.startsWith("{"));
		expect(JSON.parse(returned ?? "null")).toMatchObject({
			value: "12",
			status: { allowed: false },
			rejected: "denied",
			saved: 12,
			described: true,
			discovered: ["twice"],
			namespace: "checks",
			available: true,
		});
		expect(output).toContain("denied");
		expect(output).toContain("visible");
		expect(result.details).toMatchObject({
			calls: [
				{ name: "failure", status: "error" },
				{ name: "twice", status: "ok" },
				{ name: "status", status: "error" },
			],
		});
	} finally {
		await runtime.close(context);
		await sandbox.close();
	}
});
