import * as files from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { NodeExecutionEnv } from "../src/environments/node.ts";

vi.mock("node:fs/promises", async (load) => ({ ...(await load<typeof files>()), open: vi.fn() }));
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

test.each(["directory", "file", "replaced", "sync-failed", "close-failed"])(
	"the Windows directory-flush boundary checks names and handles and closes them: %s",
	async (scenario) => {
		const actual = await vi.importActual<typeof files>("node:fs/promises");
		const cwd = await files.mkdtemp(join(tmpdir(), "ark-directory-platform-"));
		const filename = join(cwd, "file");
		await files.writeFile(filename, "unchanged");
		const env = new NodeExecutionEnv({ cwd });
		const handle = await actual.open(scenario === "replaced" ? filename : cwd, scenario === "replaced" ? "r+" : "r");
		const closed = vi.spyOn(handle, "close");
		try {
			const original = process;
			vi.stubGlobal(
				"process",
				new Proxy(original, {
					get(target, key) {
						return key === "platform" ? "win32" : Reflect.get(target, key);
					},
				}),
			);
			vi.mocked(files.open).mockResolvedValue(handle);
			if (scenario === "sync-failed")
				vi.spyOn(handle, "sync").mockRejectedValue(Object.assign(new Error("device refused"), { code: "EIO" }));
			if (scenario === "close-failed") {
				closed.mockImplementation(async () => {
					closed.mockRestore();
					await handle.close();
					throw new Error("already closed");
				});
			}
			const result = await env.flushDir(scenario === "file" ? filename : cwd, context);
			if (scenario === "file" || scenario === "replaced")
				expect(result).toMatchObject({ ok: false, error: { code: "not_directory" } });
			else expect(result.ok).toBe(scenario !== "sync-failed");
			if (scenario === "file") expect(files.open).not.toHaveBeenCalled();
			else if (scenario !== "close-failed") expect(closed).toHaveBeenCalledOnce();
		} finally {
			vi.unstubAllGlobals();
			await handle.close().catch(() => {});
			await files.rm(cwd, { recursive: true, force: true });
		}
	},
);
