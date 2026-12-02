import { tmpdir } from "node:os";
import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";
import { Connection, localDaemon, openTerminal } from "../src/index.ts";

test.skipIf(process.platform !== "linux").each(["exit", "close"] as const)(
	"a terminal's %s ends background jobs in separate process groups",
	async (ending) => {
		const connection = new Connection({ command: [process.env.ARK_ENV_DAEMON ?? localDaemon()] });
		let output = "";
		const terminal = await openTerminal(connection, {
			cwd: tmpdir(),
			argv: ["bash", "--noprofile", "--norc"],
			cols: 80,
			rows: 24,
			onData: (bytes) => {
				output += new TextDecoder().decode(bytes);
			},
		});
		void terminal.exited.catch(() => {});
		let job: number | undefined;
		try {
			terminal.write("sleep 120 </dev/null >/dev/null 2>&1 & printf 'JOB:%s\\n' $!\n");
			await vi.waitFor(() => {
				job = Number(/JOB:(\d+)/.exec(output)?.[1]);
				expect(job).toBeGreaterThan(1);
			});
			if (ending === "exit") terminal.write("exit\n");
			else terminal.close();
			await terminal.exited.catch(() => {});
			await vi.waitFor(
				async () => {
					const stat = await readFile(`/proc/${job}/stat`, "utf8").catch(() => undefined);
					expect(stat === undefined || stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z ")).toBe(true);
				},
				{ timeout: 5000 },
			);
		} finally {
			terminal.close();
			connection.close();
		}
	},
);
