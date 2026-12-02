import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { bundleCoverage } from "../../../scripts/coverage-instrument.ts";

test("compiled JavaScript image preparation finds its sibling worker and preserves a PNG", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-compiled-images-")),
		collector = bundleCoverage(process.env.ARK_COVERAGE_DIRECTORY);
	try {
		await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
		await symlink(
			fileURLToPath(new URL("../../../node_modules", import.meta.url)),
			join(directory, "node_modules"),
			"junction",
		);
		await build({
			entryPoints: [fileURLToPath(new URL("../src/images/node.ts", import.meta.url))],
			outfile: join(directory, "node.js"),
			bundle: true,
			platform: "node",
			format: "esm",
			packages: "external",
			conditions: ["source"],
			plugins: [collector.plugin],
		});
		await build({
			entryPoints: [fileURLToPath(new URL("../src/images/node-worker.ts", import.meta.url))],
			outfile: join(directory, "node-worker.js"),
			bundle: true,
			platform: "node",
			format: "esm",
			packages: "external",
			conditions: ["source"],
		});
		await writeFile(
			join(directory, "run.mjs"),
			`
import {writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {PhotonImage} from "@silvia-odwyer/photon/photon_rs.js";
import {createNodePhotonImages} from "./node.js";
await createNodePhotonImages({worker:false});
const pixel=new PhotonImage(new Uint8Array([25,75,125,255]),1,1),bytes=pixel.get_bytes();pixel.free();
const processor=await createNodePhotonImages({idleMs:0});
const result=await processor.prepare(bytes,"image/png",{maxWidth:8,maxHeight:8,maxBytes:10000});
await delay(50);
writeFileSync(process.argv[2],JSON.stringify({result,expected:Buffer.from(bytes).toString("base64"),coverage:globalThis.__VITEST_COVERAGE__}));
`,
		);
		const output = join(directory, "result.json");
		await promisify(execFile)(process.execPath, [join(directory, "run.mjs"), output], { timeout: 15000 });
		const observed = JSON.parse(await readFile(output, "utf8"));
		expect(observed.result).toEqual({ data: observed.expected, mimeType: "image/png" });
		if (observed.coverage) collector.write(observed.coverage);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
