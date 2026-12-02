import { expect, test } from "vitest";
import { CodemodeSandbox, InlineCodemodeSandbox, loadQuickJSWasm } from "../src/index.ts";

test.each([false, true])(
	"scripts can shadow tool and console globals with lexical declarations: worker=%s",
	async (worker) => {
		const options = { tools: [{ name: "number", description: "Return a number", execute: () => 7 }] };
		const sandbox = worker
			? new CodemodeSandbox(options)
			: new InlineCodemodeSandbox({ ...options, wasm: loadQuickJSWasm() });
		try {
			for (const declaration of ["const", "let"])
				for (const name of ["tools", "console"]) {
					const result = await sandbox.execute(
						`${declaration} ${name} = await globalThis.tools.number(); text(${name}); globalThis.console.log("global console"); return ${name} + 1;`,
					);
					expect(result).toMatchObject({
						ok: true,
						value: 8,
						output: [
							{ type: "text", text: "7" },
							{ type: "text", text: "global console", console: true },
						],
						calls: [{ name: "number", status: "ok" }],
					});
				}
		} finally {
			await sandbox.close();
		}
	},
);
