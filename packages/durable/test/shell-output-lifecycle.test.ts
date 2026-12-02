import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@ark/core/context";
import { afterEach, expect, test, vi } from "vitest";
import { err, FileError, getOrThrow, ok } from "../src/environments/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});
async function fixture(shellEnv?: NodeJS.ProcessEnv) {
	const cwd = await mkdtemp(join(tmpdir(), "ark-shell-output-"));
	const env = new NodeExecutionEnv({ cwd, shellEnv });
	return {
		env,
		cwd,
		async [Symbol.asyncDispose]() {
			await env.cleanup(context);
			await rm(cwd, { recursive: true, force: true });
		},
	};
}

test.each(["\n", "one\n", "one\n\n"])("a trailing newline counts only complete output lines: %j", async (text) => {
	await using app = await fixture();
	let output = "";
	const result = getOrThrow(
		await app.env.exec(
			[process.execPath, "-e", `process.stdout.write(${JSON.stringify(text)})`],
			{
				spill: { afterBytes: 1024, afterLines: 1 },
				onOutput(chunk) {
					output += chunk;
				},
			},
			context,
		),
	);
	expect(result.exitCode).toBe(0);
	expect(output).toBe(text);
	if (text === "one\n\n") {
		expect(result.spillPath).toBeTypeOf("string");
		expect(await readFile(result.spillPath!, "utf8")).toBe(text);
	} else expect(result.spillPath).toBeUndefined();
});

test.each([false, true])("inheritEnv=%s selects exactly which environment reaches the command", async (inheritEnv) => {
	vi.stubEnv("ARK_SHELL_PARENT", "parent");
	await using app = await fixture({ ARK_SHELL_HOST: "host", ARK_SHELL_OVERRIDE: "host" });
	let output = "";
	const result = await app.env.exec(
		[
			process.execPath,
			"-e",
			`process.stdout.write(JSON.stringify([
		process.env.ARK_SHELL_PARENT ?? null, process.env.ARK_SHELL_HOST ?? null,
		process.env.ARK_SHELL_OVERRIDE, process.env.ARK_SHELL_COMMAND
	]))`,
		],
		{
			inheritEnv,
			env: { ARK_SHELL_OVERRIDE: "command", ARK_SHELL_COMMAND: "only" },
			onOutput: (text) => {
				output += text;
			},
		},
		context,
	);
	expect(getOrThrow(result).exitCode).toBe(0);
	expect(JSON.parse(output)).toEqual([inheritEnv ? "parent" : null, inheritEnv ? "host" : null, "command", "only"]);
});

test("cancellation during working-directory resolution returns an aborted command", async () => {
	await using app = await fixture();
	const controller = new AbortController();
	expect(
		await app.env.exec(
			[process.execPath, "-e", 'require("node:fs").writeFileSync("cancelled-command", "unexpected")'],
			{
				get cwd() {
					controller.abort();
					return ".";
				},
			},
			withAbortSignal(controller.signal, context),
		),
	).toMatchObject({ ok: false, error: { code: "aborted" } });
	expect(getOrThrow(await app.env.exists("cancelled-command", context))).toBe(false);
});

test("failed spill-file acquisition reports the storage failure and leaves the environment usable", async () => {
	await using app = await fixture();
	vi.spyOn(app.env, "createTempFile").mockResolvedValueOnce(err(new FileError("permission_denied", "spill denied")));
	const result = await app.env.exec(
		[process.execPath, "-e", 'process.stdout.write("output"); setInterval(() => {}, 1000)'],
		{
			spill: { afterBytes: 0, afterLines: 0 },
			timeout: 5,
		},
		context,
	);
	expect(result).toMatchObject({ ok: false, error: { code: "unknown", cause: { message: "spill denied" } } });
	expect(getOrThrow(await app.env.exec([process.execPath, "-e", ""], undefined, context)).exitCode).toBe(0);
});

test.each(["timeout", "aborted"] as const)(
	"%s retains the completed spill path and its partial output",
	async (reason) => {
		await using app = await fixture();
		const path = join(app.cwd, "partial.log");
		const controller = new AbortController(),
			retained = Promise.withResolvers<void>();
		vi.spyOn(app.env, "createTempFile").mockImplementationOnce(async () => {
			await writeFile(path, "");
			retained.resolve();
			return ok(path);
		});
		const pending = app.env.exec(
			[process.execPath, "-e", 'process.stdout.write("saved prefix\\n"); setInterval(() => {}, 1000)'],
			{
				spill: { afterBytes: 0, afterLines: 0 },
				timeout: reason === "timeout" ? 1 : 5,
			},
			withAbortSignal(controller.signal, context),
		);
		await retained.promise;
		await vi.waitFor(async () => {
			expect(await readFile(path, "utf8")).toBe("saved prefix\n");
		});
		if (reason === "aborted") controller.abort();
		expect(await pending).toMatchObject({ ok: false, error: { code: reason, spillPath: path } });
		expect(await readFile(path, "utf8")).toBe("saved prefix\n");
	},
);

test("process completion waits for delayed spill creation and writes the full queued output", async () => {
	await using app = await fixture();
	const path = join(app.cwd, "complete.log");
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	vi.spyOn(app.env, "createTempFile").mockImplementationOnce(async () => {
		entered.resolve();
		await release.promise;
		await writeFile(path, "");
		return ok(path);
	});
	let finished = false;
	const pending = app.env
		.exec(
			[process.execPath, "-e", 'process.stdout.write("complete output\\n")'],
			{
				spill: { afterBytes: 0, afterLines: 0 },
				timeout: 5,
			},
			context,
		)
		.then((result) => {
			finished = true;
			return result;
		});
	try {
		await entered.promise;
		expect(finished).toBe(false);
		release.resolve();
		expect(getOrThrow(await pending)).toEqual({ exitCode: 0, spillPath: path });
		expect(await readFile(path, "utf8")).toBe("complete output\n");
	} finally {
		release.resolve();
		await pending;
	}
});

test.each([false, true])(
	"shell completion drains output without waiting for a descendant's inherited pipe, delayed spill=%s",
	async (delayedSpill) => {
		await using app = await fixture();
		const path = join(app.cwd, "descendant.log");
		if (delayedSpill)
			vi.spyOn(app.env, "createTempFile").mockImplementationOnce(async () => {
				await new Promise<void>((resolve) => setTimeout(resolve, 250));
				await writeFile(path, "");
				return ok(path);
			});
		const descendant = 'process.send("ready"); process.disconnect(); setTimeout(() => {}, 5000)';
		const parent = `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", ${JSON.stringify(descendant)}], {
  stdio: ["ignore", "inherit", "inherit", "ipc"]
});
child.once("message", () => { process.stdout.write(String(child.pid) + "\\n"); process.exit(0); });
`;
		let output = "",
			pid: number | undefined;
		try {
			const result = await app.env.exec(
				[process.execPath, "-e", parent],
				{
					timeout: 3,
					...(delayedSpill ? { spill: { afterBytes: 0, afterLines: 0 } } : {}),
					onOutput(text) {
						output += text;
						if (/^\d+\n$/.test(output)) pid = Number(output.trim());
					},
				},
				context,
			);
			expect(getOrThrow(result)).toEqual({ exitCode: 0, ...(delayedSpill ? { spillPath: path } : {}) });
			expect(pid).toBeGreaterThan(1);
			if (pid === undefined) throw new Error("The descendant did not announce its PID");
			const descendantPid = pid;
			expect(() => process.kill(descendantPid, 0)).not.toThrow();
			if (delayedSpill) expect(await readFile(path, "utf8")).toBe(output);
		} finally {
			if (pid !== undefined) process.kill(pid, "SIGKILL");
		}
	},
);
