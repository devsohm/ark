import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

it("releases permission values and owners independently", () => {
	execFileSync(
		process.execPath,
		[
			"--expose-gc",
			"--conditions=source",
			fileURLToPath(new URL("./fixtures/permission-cache-lifetimes.ts", import.meta.url)),
		],
		{ timeout: 10000 },
	);
});
