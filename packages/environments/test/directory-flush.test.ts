import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { NodeExecutionEnv } from "@ark/durable/environments/node";
import { expect, test } from "vitest";
import { Connection, localDaemon, RemoteExecutionEnv } from "../src/index.ts";

test.each([false, true])(
	"directory flush persists a directory and rejects files, missing paths and cancellation: remote=%s",
	async (remote) => {
		const cwd = await mkdtemp(join(tmpdir(), "ark-directory-flush-"));
		const connection = new Connection({ command: [localDaemon()] });
		const env = remote
			? new RemoteExecutionEnv({ connection, id: "flush-directory", cwd })
			: new NodeExecutionEnv({ cwd });
		try {
			await writeFile(join(cwd, "file"), "unchanged");
			expect(await env.flushDir(".", context)).toEqual({ ok: true, value: undefined });
			expect(await env.flushDir("file", context)).toMatchObject({
				ok: false,
				error: { code: "not_directory", path: join(cwd, "file") },
			});
			expect(await env.flushDir("missing", context)).toMatchObject({ ok: false, error: { code: "not_found" } });
			expect(await env.flushDir(".", { ...context, abortSignal: AbortSignal.abort() })).toMatchObject({
				ok: false,
				error: { code: "aborted" },
			});
			if (process.platform !== "win32") {
				await symlink(cwd, join(cwd, "link"));
				expect((await env.flushDir("link", context)).ok).toBe(true);
				execFileSync("mkfifo", [join(cwd, "pipe")]);
				expect(await env.flushDir("pipe", context)).toMatchObject({ ok: false, error: { code: "not_directory" } });
			}
		} finally {
			connection.close();
			await rm(cwd, { recursive: true, force: true });
		}
	},
);

test("an older daemon refuses directory flushing without dispatching an unsupported operation", async () => {
	const peer = fileURLToPath(new URL("./fixtures/peer.ts", import.meta.url));
	const connection = new Connection({ command: [process.execPath, peer] });
	try {
		const env = new RemoteExecutionEnv({ connection, id: "old-directory-flush", cwd: "/work" });
		expect(await env.flushDir(".", context)).toMatchObject({
			ok: false,
			error: { code: "not_supported", path: "/work" },
		});
	} finally {
		connection.close();
	}
});
