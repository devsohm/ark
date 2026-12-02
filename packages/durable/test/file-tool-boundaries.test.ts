import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxToolCall } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, type Context, withAbortSignal } from "@ark/core/context";
import { Type } from "typebox";
import { expect, test, vi } from "vitest";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { type ToolExecutionApi, type ToolExecutionResult, type ToolPark } from "../src/runtime-types.ts";
import {
	AssistantEntry,
	createRegistry,
	defineTool,
	Runtime,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
} from "../src/index.ts";
import { createEditTool } from "../src/tools/edit.ts";
import { createReadTool, type ReadToolInput } from "../src/tools/read.ts";
import { createWriteTool } from "../src/tools/write.ts";

async function application(
	action: (
		env: NodeExecutionEnv,
		api: ToolExecutionApi,
		invocation: Context,
	) => Promise<ToolExecutionResult | ToolPark>,
) {
	const cwd = await mkdtemp(join(tmpdir(), "ark-file-boundaries-"));
	const env = new NodeExecutionEnv({ cwd });
	let returned: ToolExecutionResult | ToolPark | undefined;
	const probe = defineTool({
		name: "file_probe",
		description: "Compose a file operation inside an active tool invocation.",
		parameters: Type.Object({}),
		async execute(_args, api, invocation) {
			returned = await action(env, api, invocation);
			return returned;
		},
	});
	const registry = createRegistry();
	registry.install({ name: "files", tools: [probe] });
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry, env: () => env },
		context,
	);
	const root = await runtime.root(context);
	return {
		cwd,
		env,
		async run() {
			const taskId = await root.commit(async (tx) => {
				const assistant = await tx.appendEntry(AssistantEntry, root.id, {
					model: [
						fauxAssistantMessage([fauxToolCall("file_probe", {}, { id: "file-call" })], { stopReason: "toolUse" }),
					],
				});
				return tx.createTask(
					ToolTask,
					{ kind: "model", assistant: assistant.id, callId: "file-call" },
					{ ownership: { kind: "conversation" } },
				);
			}, context);
			const task = await runtime.waitForTask(taskId, context);
			const entry = (await root.entries({}, 100, undefined, context)).items.find(
				(entry) => ToolResultEntry.is(entry) && entry.byTaskId === taskId,
			);
			const message = entry?.model?.[0];
			if (message?.role !== "toolResult") throw new Error("The file operation did not save a tool result");
			return { task, message, result: returned };
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
			await env.cleanup(context);
			await rm(cwd, { recursive: true, force: true });
		},
	};
}

test.each([
	{ name: "NaN limit", input: { limit: Number.NaN }, expected: "" },
	{ name: "infinite limit", input: { limit: Infinity }, expected: "first\nsecond\nthird" },
	{ name: "NaN offset", input: { offset: Number.NaN }, expected: "first\nsecond\nthird" },
	{ name: "negative infinite offset", input: { offset: -Infinity }, expected: "first\nsecond\nthird" },
	{ name: "NaN limit after the first line", input: { offset: 2, limit: Number.NaN }, expected: "" },
] satisfies { name: string; input: Omit<ReadToolInput, "path">; expected: string }[])(
	"a programmatic read handles $name without changing the saved file",
	async ({ input, expected }) => {
		await using app = await application((_env, api, invocation) =>
			createReadTool().execute({ path: "notes", ...input }, api, invocation),
		);
		await writeFile(join(app.cwd, "notes"), "first\nsecond\nthird");
		const result = await app.run();
		expect(result.task.state.outcome.status).toBe("completed");
		expect(result.message.isError).toBe(false);
		expect(result.result?.structuredOutput).toBe(expected);
		expect(result.result?.diagnostics).toEqual([]);
		expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe("first\nsecond\nthird");
	},
);

test("a read with no matching path reports its failure and a later file can be read", async () => {
	await using app = await application((_env, api, invocation) =>
		createReadTool().execute({ path: "missing" }, api, invocation),
	);
	const missing = await app.run();
	expect(missing.task.state.outcome.status).toBe("failed");
	expect(missing.message.isError).toBe(true);
	expect(missing.message.content).toContainEqual({ type: "text", text: expect.stringContaining("ENOENT") });
	await writeFile(join(app.cwd, "missing"), "created later");
	const found = await app.run();
	expect(found.message.isError).toBe(false);
	expect(found.result?.structuredOutput).toBe("created later");
});

test("a fractional read of an oversized first line returns a bounded warning", async () => {
	await using app = await application((_env, api, invocation) =>
		createReadTool().execute({ path: "wide", offset: 1.5 }, api, invocation),
	);
	await writeFile(join(app.cwd, "wide"), "x".repeat(60000));
	const result = await app.run();
	expect(result.message.isError).toBe(false);
	expect(result.result?.structuredOutput).toBe("");
	expect(result.result?.details).toMatchObject({
		truncation: { firstLineExceedsLimit: true, outputBytes: 51200, outputLines: 1 },
	});
	expect(result.result?.diagnostics).toEqual([
		expect.objectContaining({ severity: "warn", code: "truncated", message: expect.stringContaining("Line 1.5") }),
	]);
});

test("a read accepts a mentioned file path and returns its original content", async () => {
	await using app = await application((_env, api, invocation) =>
		createReadTool().execute({ path: "@notes" }, api, invocation),
	);
	await writeFile(join(app.cwd, "notes"), "Mentioned file");
	const result = await app.run();
	expect(result.message.isError).toBe(false);
	expect(result.result?.structuredOutput).toBe("Mentioned file");
	expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe("Mentioned file");
});

test.each([Infinity, 1e99])(
	"a read with an unrepresentable line offset %s reports the file's actual line count",
	async (offset) => {
		await using app = await application((_env, api, invocation) =>
			createReadTool().execute({ path: "notes", offset }, api, invocation),
		);
		await writeFile(join(app.cwd, "notes"), "first\nsecond");
		const result = await app.run();
		expect(result.task.state.outcome.status).toBe("failed");
		expect(result.message.isError).toBe(true);
		expect(result.message.content).toContainEqual({
			type: "text",
			text: expect.stringContaining("beyond end of file (2 lines total)"),
		});
		expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe("first\nsecond");
	},
);

test("a read bounded by bytes reports omitted complete lines and preserves the source", async () => {
	await using app = await application((_env, api, invocation) =>
		createReadTool().execute({ path: "notes" }, api, invocation),
	);
	const content = ("a".repeat(999) + "\n").repeat(80);
	await writeFile(join(app.cwd, "notes"), content);
	const result = await app.run();
	expect(result.message.isError).toBe(false);
	expect(result.result?.structuredOutput).toBe(Array<string>(51).fill("a".repeat(999)).join("\n"));
	expect(result.result?.details).toMatchObject({
		truncation: { truncated: true, truncatedBy: "bytes", outputLines: 51 },
	});
	expect(result.result?.diagnostics).toContainEqual(
		expect.objectContaining({ code: "truncated", message: expect.stringContaining("50.0KB limit") }),
	);
	expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe(content);
});

test.each([
	{ tool: "write", stage: "before" },
	{ tool: "write", stage: "after-write" },
	{ tool: "edit", stage: "before" },
	{ tool: "edit", stage: "after-read" },
	{ tool: "edit", stage: "after-write" },
] as const)("$tool cancellation $stage retains its file effect and releases the queue", async ({ tool, stage }) => {
	const controller = new AbortController();
	let retry = false;
	const firstContent = stage === "after-write" ? "after" : "before";
	await using app = await application((_env, api, invocation) => {
		const selected = retry ? invocation : withAbortSignal(controller.signal, invocation);
		return tool === "write"
			? createWriteTool().execute({ path: "notes", content: retry ? "done" : "after" }, api, selected)
			: createEditTool().execute(
					{ path: "notes", edits: [{ oldText: retry ? firstContent : "before", newText: retry ? "done" : "after" }] },
					api,
					selected,
				);
	});
	await writeFile(join(app.cwd, "notes"), "before");
	const operation = stage === "before" ? "canonicalPath" : stage === "after-read" ? "readTextFile" : "writeFile";
	let restore: () => void;
	if (operation === "writeFile") {
		const write = app.env.writeFile.bind(app.env);
		const watched = vi.spyOn(app.env, "writeFile").mockImplementation(async (...args) => {
			const result = await write(...args);
			controller.abort();
			return result;
		});
		restore = () => watched.mockRestore();
	} else {
		const read =
			operation === "canonicalPath" ? app.env.canonicalPath.bind(app.env) : app.env.readTextFile.bind(app.env);
		const watched = vi.spyOn(app.env, operation).mockImplementation(async (...args) => {
			const result = await read(...args);
			controller.abort();
			return result;
		});
		restore = () => watched.mockRestore();
	}
	try {
		const result = await app.run();
		expect(controller.signal.aborted).toBe(true);
		expect(result.task.state.outcome.status).toBe("failed");
		expect(result.message.isError).toBe(true);
		expect(result.message.content).toContainEqual({ type: "text", text: expect.stringContaining("Operation aborted") });
		expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe(firstContent);
	} finally {
		restore();
	}
	retry = true;
	expect((await app.run()).message.isError).toBe(false);
	expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe("done");
});

test.each([
	null,
	7,
	[],
	{ path: "note", edits: "not JSON" },
	{ path: "note", edits: "null" },
	{ path: "note", edits: '{"oldText":"before"}' },
	{ path: "note", edits: '{"newText":"after"}' },
	{ path: "note", edits: '"text"' },
	{ path: "note", edits: { oldText: "before", newText: 7 } },
])("edit argument preparation leaves invalid input %j for validation", (input) => {
	const tool = createEditTool();
	if (!tool.prepareArguments) throw new Error("The edit tool must prepare legacy arguments");
	expect(tool.prepareArguments(input)).toEqual(input);
});

test("a direct edit with no replacements fails before changing the file", async () => {
	await using app = await application((_env, api, invocation) =>
		createEditTool().execute({ path: "notes", edits: [] }, api, invocation),
	);
	await writeFile(join(app.cwd, "notes"), "before");
	const result = await app.run();
	expect(result.message.isError).toBe(true);
	expect(result.message.content).toContainEqual({
		type: "text",
		text: expect.stringContaining("edits must contain at least one replacement"),
	});
	expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe("before");
});

test.each([false, true])("overlapping writes to one file stay ordered when the first fails: %s", async (failFirst) => {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const secondCanonical = Promise.withResolvers<void>();
	const writes: string[] = [];
	await using app = await application(async (_env, api, invocation) => {
		const writer = createWriteTool();
		const first = writer.execute({ path: "notes", content: "first" }, api, invocation);
		await entered.promise;
		const second = writer.execute({ path: "./notes", content: "second" }, api, invocation);
		await secondCanonical.promise;
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(writes).toEqual(["first"]);
		release.resolve();
		const results = await Promise.allSettled([first, second]);
		expect(results.map((result) => result.status)).toEqual([failFirst ? "rejected" : "fulfilled", "fulfilled"]);
		if (results[0]?.status === "rejected") expect(results[0].reason).toMatchObject({ message: "first write failed" });
		expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe("second");
		return writer.execute({ path: "notes", content: "third" }, api, invocation);
	});
	await writeFile(join(app.cwd, "notes"), "before");
	const canonical = app.env.canonicalPath.bind(app.env);
	let calls = 0;
	const canonicalSpy = vi.spyOn(app.env, "canonicalPath").mockImplementation(async (...args) => {
		const result = await canonical(...args);
		if (++calls === 2) secondCanonical.resolve();
		return result;
	});
	const write = app.env.writeFile.bind(app.env);
	const writeSpy = vi.spyOn(app.env, "writeFile").mockImplementation(async (...args) => {
		writes.push(String(args[1]));
		if (args[1] === "first") {
			entered.resolve();
			await release.promise;
			if (failFirst) throw new Error("first write failed");
		}
		return write(...args);
	});
	try {
		const result = await app.run();
		expect(result.message.isError).toBe(false);
		expect(writes).toEqual(["first", "second", "third"]);
		expect(await readFile(join(app.cwd, "notes"), "utf8")).toBe("third");
	} finally {
		release.resolve();
		writeSpy.mockRestore();
		canonicalSpy.mockRestore();
	}
});
