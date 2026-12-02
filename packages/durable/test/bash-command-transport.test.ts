import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { getOrThrow } from "../src/environments/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";

test.skipIf(process.platform === "win32").each(["bash.exe", "WindowsApps/bash.exe"])(
	"Windows shell selection uses the correct transport with a real Bash process: %s",
	async (path) => {
		const cwd = await mkdtemp(join(tmpdir(), "ark-bash-transport-"));
		const shell = join(cwd, path),
			env = new NodeExecutionEnv({ cwd, shellPath: shell });
		try {
			await mkdir(join(cwd, "WindowsApps"));
			await symlink("/bin/bash", shell);
			vi.stubGlobal("process", { ...process, platform: "win32" });
			const payload = "x".repeat(12000) + "'quoted' 日本";
			const command = `payload='${payload.replaceAll("'", "'\\''")}'; printf '%s|%s|%s' "\${ARK_BASH_COMMAND-unset}" "$LINENO" "$payload"`;
			let output = "";
			expect(
				getOrThrow(
					await env.exec(
						command,
						{
							inheritEnv: false,
							env: { ARK_BASH_COMMAND: "caller value" },
							onOutput: (text) => {
								output += text;
							},
						},
						context,
					),
				).exitCode,
			).toBe(0);
			expect(output).toBe(`${path.startsWith("WindowsApps") ? "caller value" : "unset"}|1|${payload}`);
		} finally {
			vi.unstubAllGlobals();
			await env.cleanup(context);
			await rm(cwd, { recursive: true, force: true });
		}
	},
);
