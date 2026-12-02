import { mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxToolCall } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { afterEach, expect, test, vi } from "vitest";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { AssistantEntry, createRegistry, Runtime, MemoryStorage, ToolResultEntry, ToolTask } from "../src/index.ts";
import { createReadTool, type ReadToolInput } from "../src/tools/read.ts";

afterEach(() => vi.restoreAllMocks());

async function application() {
	const cwd = await mkdtemp(join(tmpdir(), "ark-read-lifetime-")),
		env = new NodeExecutionEnv({ cwd }),
		tool = createReadTool(),
		registry = createRegistry(),
		returned: Awaited<ReturnType<typeof tool.execute>>[] = [];
	const recorded: typeof tool = {
		...tool,
		async execute(args, api, ctx) {
			const result = await tool.execute(args, api, ctx);
			returned.push(result);
			return result;
		},
	};
	registry.install({ name: "files", tools: [recorded] });
	const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry, env: () => env },
			context,
		),
		root = await runtime.root(context);
	return {
		cwd,
		env,
		async read(args: ReadToolInput) {
			const id = await root.commit(async (tx) => {
				const assistant = await tx.appendEntry(AssistantEntry, root.id, {
					model: [fauxAssistantMessage([fauxToolCall("read", args, { id: "read-call" })], { stopReason: "toolUse" })],
				});
				return tx.createTask(
					ToolTask,
					{ kind: "model", assistant: assistant.id, callId: "read-call" },
					{
						ownership: { kind: "conversation" },
					},
				);
			}, context);
			const task = await runtime.waitForTask(id, context),
				entries = await root.entries({}, 100, undefined, context),
				entry = entries.items.find((item) => ToolResultEntry.is(item) && item.byTaskId === id),
				message = entry?.model?.[0];
			if (message?.role !== "toolResult") throw new Error("No saved read result");
			return { task, message, result: returned.at(-1) };
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
			await env.cleanup(context);
			await rm(cwd, { recursive: true, force: true });
		},
	};
}

test.each([
	{ limit: -1, expected: "a\nb\nc" },
	{ limit: -2, expected: "a\nb" },
	{ limit: -4, expected: "" },
])("read interprets limit $limit relative to the end of the selected text", async ({ limit, expected }) => {
	await using app = await application();
	await writeFile(join(app.cwd, "notes"), "a\nb\nc\nd");
	const result = await app.read({ path: "notes", limit });
	expect(result.task.state.outcome.status).toBe("completed");
	expect(result.message.isError).toBe(false);
	expect(result.result?.structuredOutput).toBe(expected);
});

test.each(["grows", "shrinks-once", "keeps-changing", "truncated-after-scan"] as const)(
	"read closes its reader and returns a coherent result when a concurrent writer %s",
	async (mutation) => {
		await using app = await application();
		const path = join(app.cwd, "notes"),
			original = app.env.openBinaryReader.bind(app.env);
		await writeFile(path, "original content");
		let infoCalls = 0;
		const closes: ReturnType<typeof vi.spyOn>[] = [];
		vi.spyOn(app.env, "openBinaryReader").mockImplementation(async (...args) => {
			const result = await original(...args);
			if (!result.ok) return result;
			const reader = result.value,
				info = reader.info.bind(reader),
				scan = reader.scanLines.bind(reader);
			closes.push(vi.spyOn(reader, "close"));
			vi.spyOn(reader, "info").mockImplementation(async (ctx) => {
				const before = await info(ctx);
				infoCalls++;
				if (infoCalls === 1 && mutation === "grows") await writeFile(path, "original content\nnew line");
				if (infoCalls === 1 && (mutation === "shrinks-once" || mutation === "keeps-changing"))
					await writeFile(path, "short");
				if (infoCalls === 3 && mutation === "keeps-changing") await writeFile(path, "x");
				return before;
			});
			if (mutation === "truncated-after-scan") {
				let truncated = false;
				vi.spyOn(reader, "scanLines").mockImplementation(async (...input) => {
					const value = await scan(...input);
					if (!truncated) {
						truncated = true;
						await truncate(path, 0);
					}
					return value;
				});
			}
			return result;
		});
		const result = await app.read({ path: "notes" });
		if (mutation === "keeps-changing") {
			expect(result.task.state.outcome.status).toBe("failed");
			expect(result.message.isError).toBe(true);
			expect(result.message.content).toContainEqual({
				type: "text",
				text: expect.stringContaining("notes changed while it was read"),
			});
		} else {
			expect(result.task.state.outcome.status).toBe("completed");
			expect(result.message.isError).toBe(false);
			expect(result.result?.structuredOutput).toBe(
				mutation === "grows" ? "original content\nnew line" : mutation === "shrinks-once" ? "short" : "",
			);
		}
		expect(closes).toHaveLength(1);
		expect(closes[0]).toHaveBeenCalledOnce();
		expect(await readFile(path, "utf8")).toBe(
			mutation === "keeps-changing"
				? "x"
				: mutation === "grows"
					? "original content\nnew line"
					: mutation === "shrinks-once"
						? "short"
						: "",
		);
	},
);

test("an image can be read without a selected model and retains its bytes without a capability warning", async () => {
	await using app = await application();
	const bytes = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
	await writeFile(join(app.cwd, "pixel.png"), bytes);
	const result = await app.read({ path: "pixel.png" });
	expect(result.task.state.outcome.status).toBe("completed");
	expect(result.message.isError).toBe(false);
	expect(result.message.details).toBeUndefined();
	expect(result.result?.structuredOutput).toEqual({
		type: "image",
		data: bytes.toString("base64"),
		mimeType: "image/png",
	});
	expect(result.message.content).toContainEqual({
		type: "image",
		data: bytes.toString("base64"),
		mimeType: "image/png",
	});
});
