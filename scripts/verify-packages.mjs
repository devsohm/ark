import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const directory = path.resolve(process.argv[2] ?? "");
const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run this script with npm run verify:packages.");
const consumer = mkdtempSync(path.join(tmpdir(), "ark-packages-"));
function run(args, cwd) {
	const result = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`Verification failed with exit code ${result.status}.`);
}
try {
	for (const line of readFileSync(path.join(directory, "SHA256SUMS"), "utf8").trim().split("\n")) {
		const [expected, filename] = line.split("  ");
		assert.equal(
			createHash("sha256")
				.update(readFileSync(path.join(directory, filename)))
				.digest("hex"),
			expected,
			filename,
		);
	}
	const dependencies = Object.fromEntries(
		Object.entries(manifest.dependencies).map(([name, file]) => [
			name,
			"file:" + path.resolve(directory, file.slice(5)),
		]),
	);
	const nodeTypes = JSON.parse(readFileSync(path.join(root, "package.json"))).devDependencies["@types/node"];
	writeFileSync(
		path.join(consumer, "package.json"),
		JSON.stringify({
			private: true,
			type: "module",
			dependencies,
			devDependencies: { "@types/node": nodeTypes },
		}),
	);
	run([npm, "install", "--ignore-scripts", "--no-audit", "--no-fund"], consumer);
	for (const workspace of JSON.parse(readFileSync(path.join(root, "package.json"))).workspaces) {
		const pkg = JSON.parse(readFileSync(path.join(root, workspace, "package.json")));
		const installed = path.join(consumer, "node_modules", pkg.name);
		assert.ok(realpathSync(installed).startsWith(realpathSync(consumer) + path.sep));
		const entrypoints = JSON.parse(readFileSync(path.join(installed, "package.json")));
		assert.deepEqual(entrypoints.exports, pkg.exports, `${pkg.name}: package exports changed`);
		for (const field of ["main", "types"]) {
			assert.equal(typeof entrypoints[field], "string", `${pkg.name}: missing ${field} entrypoint`);
			assert.ok(existsSync(path.resolve(installed, entrypoints[field])), `${pkg.name}: missing ${field} file`);
		}
		if (pkg.name === "@ark/durable") {
			assert.equal(existsSync(path.join(installed, "dist/conformance/index.js")), true);
		}
		if (pkg.name === "@ark/ai") {
			const data = path.join(installed, "dist/providers/data");
			const catalog = JSON.parse(readFileSync(path.join(data, ".manifest.json"), "utf8"));
			for (const [file, digest] of Object.entries(catalog.files))
				assert.equal(
					createHash("sha256")
						.update(readFileSync(path.join(data, file)))
						.digest("hex"),
					digest,
					`${pkg.name}: installed catalog hash mismatch for ${file}`,
				);
		}
		for (const file of readdirSync(path.join(root, workspace, "dist"), {
			recursive: true,
		})) {
			if (/\.(?:js|d\.ts|json|map)$/.test(file))
				assert.deepEqual(
					readFileSync(path.join(installed, "dist", file)),
					readFileSync(path.join(root, workspace, "dist", file)),
					`${pkg.name}/${file}`,
				);
		}
		if (pkg.files.includes("native")) {
			for (const file of readdirSync(path.join(root, workspace, "native"), {
				recursive: true,
			})) {
				if (/\.(?:c|m|h|mjs|md|node)$/.test(file))
					assert.deepEqual(
						readFileSync(path.join(installed, "native", file)),
						readFileSync(path.join(root, workspace, "native", file)),
						`${pkg.name}/native/${file}`,
					);
			}
		}
		if (pkg.files.includes("docs")) {
			for (const file of readdirSync(path.join(root, workspace, "docs"), {
				recursive: true,
			})) {
				if (file.endsWith(".md"))
					assert.deepEqual(
						readFileSync(path.join(installed, "docs", file)),
						readFileSync(path.join(root, workspace, "docs", file)),
						`${pkg.name}/docs/${file}`,
					);
			}
		}
		for (const file of readdirSync(installed, { recursive: true })) {
			if (!file.endsWith(".md") || (file !== "README.md" && !["docs", "examples"].includes(file.split(path.sep)[0])))
				continue;
			const markdown = readFileSync(path.join(installed, file), "utf8");
			for (const [, target] of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
				if (target.startsWith("#") || /^[a-z][a-z\d+.-]*:/i.test(target)) continue;
				const destination = path.resolve(installed, path.dirname(file), target.split("#")[0]);
				assert.ok(existsSync(destination), `${pkg.name}/${file}: missing linked file ${target}`);
			}
		}
	}
	copyFileSync(path.join(root, "scripts/package-smoke.mjs"), path.join(consumer, "smoke.mjs"));
	run([path.join(consumer, "smoke.mjs")], consumer);
	const compiler = JSON.parse(readFileSync(path.join(root, "package.json"))).devDependencies.esbuild;
	run([npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", `esbuild@${compiler}`], consumer);
	writeFileSync(path.join(consumer, "codemode-worker-entry.mjs"), 'import "@ark/codemode/worker";');
	writeFileSync(
		path.join(consumer, "codemode-bundle-smoke.mjs"),
		`
import assert from "node:assert/strict";
import { build } from "esbuild";
import { CodemodeSandbox } from "@ark/codemode";
await build({entryPoints:["codemode-worker-entry.mjs"],outfile:"codemode-worker.mjs",bundle:true,platform:"node",format:"esm",external:["quickjs-wasi"]});
const sandbox = new CodemodeSandbox({workerUrl:new URL("./codemode-worker.mjs",import.meta.url)});
try {
 const result = await sandbox.execute("return 42;");
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(result.value,42);
} finally { await sandbox.close(); }
`,
	);
	run([path.join(consumer, "codemode-bundle-smoke.mjs")], consumer);
	const cli = spawnSync(process.execPath, [path.join(consumer, "node_modules/@ark/ai/dist/cli.js"), "--help"], {
		cwd: consumer,
		encoding: "utf8",
	});
	assert.equal(cli.status, 0, cli.stderr);
	assert.match(cli.stdout, /Usage: ark-ai/);
	assert.match(cli.stdout, /openai-codex/);
	assert.equal(existsSync(path.join(consumer, "auth.json")), false);
	writeFileSync(
		path.join(consumer, "types.ts"),
		`
import * as ai from "@ark/ai";
import * as core from "@ark/core/store";
import type { Context } from "@ark/core/context";
import { registerLazyOAuthFlows } from "@ark/ai/lazy-oauth";
import { registerLazyBedrockProvider } from "@ark/ai/lazy-bedrock-provider";
import * as codemode from "@ark/codemode";
import * as durable from "@ark/durable";
import * as env from "@ark/environments";
import * as telemetry from "@ark/telemetry";
import type { SummaryRequest, BlockedReason } from "@ark/durable";
import { StoreStorage } from "@ark/durable/storage/store";
export const packages = [ai, core, codemode, durable, env, telemetry];
export const reasons = ["missing_task", "task_too_old", "migration_failed"] satisfies BlockedReason[];
// @ts-expect-error Restart-limited tasks settle rather than remaining blocked.
export const removedReason: BlockedReason = "restart_limit";
export const summaryModel = (request: SummaryRequest) => request.model.modelId;
export const observe = (runtime: durable.Runtime, id: durable.ConversationId, context: Context) =>
  runtime.observeConversation(id, { advance() {}, end() {} }, context, { min: 2, max: 4 });
export const watchCall = (call: durable.WatchCall<unknown>) => call.kind;
export const parse = new ai.StreamingJsonParser();
export const sharedStorage = (store: core.Store, context: Context) => StoreStorage.open(store, "installed", context);
export const newEntries = [registerLazyOAuthFlows, registerLazyBedrockProvider];
`,
	);
	writeFileSync(
		path.join(consumer, "conversation-types.ts"),
		readFileSync(path.join(root, "packages/durable/test/conversation-types.test-d.ts"), "utf8").replace(
			'"../src/index.ts"',
			'"@ark/durable"',
		),
	);
	run(
		[
			path.join(path.dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))), "bin/tsc"),
			"--noEmit",
			"--strict",
			"--skipLibCheck",
			"false",
			"--module",
			"NodeNext",
			"--target",
			"ES2024",
			"--types",
			"node",
			"types.ts",
			"conversation-types.ts",
		],
		consumer,
	);
	run([npm, "uninstall", ...Object.keys(dependencies), "--no-audit", "--no-fund"], consumer);
	for (const name of Object.keys(dependencies))
		assert.equal(existsSync(path.join(consumer, "node_modules", name)), false, name);
} finally {
	rmSync(consumer, { recursive: true, force: true });
}
