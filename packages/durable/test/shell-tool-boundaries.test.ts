import { createModels, fauxAssistantMessage, fauxToolCall } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { afterEach, expect, test, vi } from "vitest";
import { ExecutionError } from "../src/environments/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { AssistantEntry, createRegistry, Runtime, MemoryStorage, ToolResultEntry, ToolTask } from "../src/index.ts";
import { createBashTool, createPowerShellTool, type BashToolInput } from "../src/tools/bash.ts";

afterEach(() => vi.restoreAllMocks());

async function application(tool = createBashTool()) {
	const env = new NodeExecutionEnv({ cwd: process.cwd() }),
		exec = vi.spyOn(env, "exec").mockResolvedValue({ ok: true, value: { exitCode: 0 } }),
		registry = createRegistry();
	registry.install({ name: "shell", tools: [tool] });
	const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry, env: () => env },
			context,
		),
		root = await runtime.root(context);
	async function start(args: BashToolInput) {
		const id = await root.commit(async (tx) => {
			const assistant = await tx.appendEntry(AssistantEntry, root.id, {
				model: [fauxAssistantMessage([fauxToolCall(tool.name, args, { id: "shell-call" })], { stopReason: "toolUse" })],
			});
			return tx.createTask(
				ToolTask,
				{ kind: "model", assistant: assistant.id, callId: "shell-call" },
				{
					ownership: { kind: "conversation" },
				},
			);
		}, context);
		runtime.resume();
		return id;
	}
	return {
		env,
		exec,
		runtime,
		root,
		start,
		async run(args: BashToolInput) {
			const id = await start(args),
				task = await runtime.waitForTask(id, context);
			const entries = await root.entries({}, 100, undefined, context),
				entry = entries.items.find((item) => ToolResultEntry.is(item) && item.byTaskId === id);
			if (!entry) throw new Error("No saved shell result");
			const message = entry.model?.[0];
			if (message?.role !== "toolResult") throw new Error("No model-facing shell result");
			return { task, entry, message };
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
			await env.cleanup(context);
		},
	};
}

for (const kind of ["bash", "powershell"] as const)
	test.each([0, -1, 2_147_483.648])(
		`${kind} rejects timeout %s before starting an environment command`,
		async (timeout) => {
			await using app = await application(kind === "bash" ? createBashTool() : createPowerShellTool());
			const { task, message } = await app.run({ command: "echo fixture", timeout });
			expect(task.state.outcome.status).toBe("failed");
			expect(message.isError).toBe(true);
			expect(message.content).toContainEqual({
				type: "text",
				text: expect.stringContaining(
					timeout > 0
						? "Invalid timeout: maximum is 2147483.647 seconds"
						: "Invalid timeout: must be a finite number of seconds",
				),
			});
			expect(app.exec).not.toHaveBeenCalled();
		},
	);

test.each([
	["timeout", "Command timed out after 3 seconds"],
	["aborted", "Command aborted"],
	["shell_unavailable", "No available shell"],
	["spawn_error", "No available shell"],
] as const)("bash preserves streamed output when the environment reports %s", async (code, message) => {
	await using app = await application();
	const error = new ExecutionError(code, "No available shell");
	error.spillPath = "/tmp/complete-shell-output.txt";
	app.exec.mockImplementation(async (_command, options, ctx) => {
		options?.onOutput?.("output before failure\n", ctx, { stream: "stderr" });
		return { ok: false, error };
	});
	const result = await app.run({ command: "fixture", timeout: 3 });
	expect(result.task.state.outcome.status).toBe("failed");
	expect(result.message.isError).toBe(true);
	expect(result.message.content).toContainEqual({ type: "text", text: expect.stringContaining(message) });
	expect(result.message.content).toContainEqual({
		type: "text",
		text: expect.stringContaining("output before failure"),
	});
	expect(result.entry.data).toMatchObject({
		diagnostics: expect.arrayContaining([
			{ severity: "info", code: "full_output", message: "Full output: /tmp/complete-shell-output.txt" },
		]),
	});
	expect(app.exec).toHaveBeenCalledOnce();
});

test("an empty PowerShell program list returns a tool error without executing a command", async () => {
	await using app = await application(createPowerShellTool({ programs: [] }));
	const { task, message } = await app.run({ command: "fixture" });
	expect(task.state.outcome.status).toBe("failed");
	expect(message.isError).toBe(true);
	expect(message.content).toContainEqual({ type: "text", text: expect.stringContaining("No command to run") });
	expect(app.exec).not.toHaveBeenCalled();
});

test("bash sends its command prefix and retains a nonzero exit as a structured error result", async () => {
	const tool = createBashTool({ commandPrefix: "set -eu" }),
		returned: Awaited<ReturnType<typeof tool.execute>>[] = [];
	await using app = await application({
		...tool,
		async execute(args, api, ctx) {
			const result = await tool.execute(args, api, ctx);
			returned.push(result);
			return result;
		},
	});
	app.exec.mockImplementation(async (_command, options, ctx) => {
		options?.onOutput?.("command output", ctx, { stream: "stdout" });
		return { ok: true, value: { exitCode: 7 } };
	});
	const { task, entry, message } = await app.run({ command: "fixture" });
	expect(task.state.outcome.status).toBe("completed");
	expect(app.exec.mock.calls[0]?.[0]).toBe("set -eu\nfixture");
	expect(message.isError).toBe(true);
	expect(message.content).toContainEqual({ type: "text", text: "command output" });
	expect(returned).toEqual([
		{
			structuredOutput: { output: "command output", truncated: false, exitCode: 7 },
			isError: true,
			diagnostics: [{ severity: "error", code: "exit_code", message: "Command exited with code 7" }],
		},
	]);
	expect(entry.data).toEqual({
		diagnostics: [{ severity: "error", code: "exit_code", message: "Command exited with code 7" }],
	});
});

test("cancelling an executing shell task propagates its signal and persists an aborted outcome", async () => {
	await using app = await application();
	const entered = Promise.withResolvers<void>();
	let observed = false;
	app.exec.mockImplementation(async (_command, _options, ctx) => {
		entered.resolve();
		if (!ctx.abortSignal) throw new Error("No cancellation signal was supplied");
		await new Promise<void>((resolve) =>
			ctx.abortSignal!.addEventListener(
				"abort",
				() => {
					observed = true;
					resolve();
				},
				{ once: true },
			),
		);
		return { ok: false, error: new ExecutionError("aborted", "Command cancelled") };
	});
	const id = await app.start({ command: "fixture" });
	await entered.promise;
	expect(await app.runtime.abortTask(id, context)).toBe("marked");
	expect((await app.runtime.waitForTask(id, context)).state.outcome.status).toBe("aborted");
	expect(observed).toBe(true);
	expect(app.exec).toHaveBeenCalledOnce();
});

test("bash leaves the environment window unset when its caller does not request retention", async () => {
	const tool = createBashTool();
	await using app = await application({
		...tool,
		execute(args, api, ctx) {
			return tool.execute(args, { ...api, outputWindow: undefined }, ctx);
		},
	});
	app.exec.mockImplementation(async (_command, options, ctx) => {
		options?.onOutput?.("unwindowed output", ctx, { stream: "stdout" });
		return { ok: true, value: { exitCode: 0 } };
	});
	const result = await app.run({ command: "fixture" });
	expect(result.task.state.outcome.status).toBe("completed");
	expect(result.message.content).toContainEqual({ type: "text", text: "unwindowed output" });
	expect(app.exec.mock.calls[0]?.[1]).not.toHaveProperty("window");
});
