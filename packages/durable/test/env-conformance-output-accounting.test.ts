import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { createEnvConformance, createExpectAssertions } from "../src/conformance/index.ts";

test.each([
	{ name: "byte overflow", retained: 60 },
	{ name: "line overflow", retained: 10 },
])("environment conformance accepts accurate skipped output after $name", async ({ retained }) => {
	const env = new NodeExecutionEnv({ cwd: tmpdir() });
	const lines = Array.from({ length: 2000 }, (_, index) => `line-${index}\n`);
	const before = lines.slice(0, 3).join("");
	const skipped = lines.slice(3, -retained).join("");
	const tail = lines.slice(-retained).join("");
	const exec = vi.spyOn(env, "exec").mockImplementation(async (_command, options, context) => {
		await options?.onOutput?.(before, context, { stream: "stdout" });
		await options?.onOutput?.(tail, context, {
			stream: "stdout",
			skipped: { bytes: Buffer.byteLength(skipped), newlines: 2000 - retained - 3, endsWithNewline: true },
		});
		return { ok: true, value: { exitCode: 0 } };
	});
	try {
		const check = createEnvConformance({
			assertions: createExpectAssertions(expect),
			withEnv: (use) => use(env),
		}).find((check) => check.name === "windowed exec keeps the exact tail and counts what it skips");
		if (!check) throw new Error("Missing windowed-output conformance case");
		await check.run();
		expect(exec).toHaveBeenCalledOnce();
	} finally {
		exec.mockRestore();
	}
});

test.each(["byte count", "newline count", "tail", "unnecessary skip"] as const)(
	"environment conformance rejects incorrect output %s",
	async (defect) => {
		const env = new NodeExecutionEnv({ cwd: tmpdir() });
		const lines = Array.from({ length: 2000 }, (_, index) => `line-${index}\n`);
		const retained = defect === "unnecessary skip" ? 3 : 60;
		const skipped = lines.slice(0, -retained).join("");
		const tail = (defect === "tail" ? lines.slice(-retained).toReversed() : lines.slice(-retained)).join("");
		const exec = vi.spyOn(env, "exec").mockImplementation(async (_command, options, context) => {
			await options?.onOutput?.(tail, context, {
				stream: "stdout",
				skipped: {
					bytes: Buffer.byteLength(skipped) + (defect === "byte count" ? 1 : 0),
					newlines: 2000 - retained + (defect === "newline count" ? 1 : 0),
					endsWithNewline: true,
				},
			});
			return { ok: true, value: { exitCode: 0 } };
		});
		try {
			const check = createEnvConformance({
				assertions: createExpectAssertions(expect),
				withEnv: (use) => use(env),
			}).find((check) => check.name === "windowed exec keeps the exact tail and counts what it skips");
			if (!check) throw new Error("Missing windowed-output conformance case");
			await expect(check.run()).rejects.toThrow();
			expect(exec).toHaveBeenCalledOnce();
		} finally {
			exec.mockRestore();
		}
	},
);
