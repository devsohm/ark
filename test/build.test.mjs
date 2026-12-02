import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

test("daemon builds replace the executable without interrupting its running process", {
	skip: process.platform !== "linux" && process.platform !== "darwin",
	timeout: 15000,
}, async () => {
	const root = await mkdtemp(join(tmpdir(), "ark-daemon-build-"));
	let child;
	try {
		await mkdir(join(root, "scripts"));
		await mkdir(join(root, "tools"));
		await mkdir(join(root, "daemon/target/release"), { recursive: true });
		const script = join(root, "scripts/build-daemon.mjs");
		await copyFile(new URL("../packages/environments/scripts/build-daemon.mjs", import.meta.url), script);
		const source = join(root, "daemon/target/release/ark-env");
		await copyFile("/bin/cat", source);
		const cargo = join(root, "tools/cargo");
		await writeFile(cargo, "#!/bin/sh\nexit 0\n");
		await chmod(cargo, 0o755);
		const env = { ...process.env, PATH: join(root, "tools") + ":" + process.env.PATH };
		delete env.CARGO_BUILD_TARGET;
		delete env.CARGO_TARGET_DIR;
		const first = await run(process.execPath, [script], { env });
		const executable = first.stdout.trim();
		child = spawn(executable, [], { stdio: ["pipe", "pipe", "pipe"] });
		const ready = once(child.stdout, "data");
		child.stdin.write("running\n");
		assert.equal(String((await ready)[0]), "running\n");
		await appendFile(source, "new build\n");
		const second = await run(process.execPath, [script], { env });
		assert.equal(second.stdout.trim(), executable);
		assert.deepEqual(await readFile(executable), await readFile(source));
		const continued = once(child.stdout, "data");
		child.stdin.write("still running\n");
		assert.equal(String((await continued)[0]), "still running\n");
		assert.equal(child.exitCode, null);
		assert.deepEqual(await readdir(join(root, "bin", `ark-env-${process.platform}-${process.arch}`)), ["ark-env"]);
	} finally {
		if (child) {
			const closed = once(child, "close");
			child.stdin.end();
			await closed;
		}
		await rm(root, { recursive: true, force: true });
	}
});

for (const fails of [false, true]) {
	test(`workspace build removes stale output and preserves its exit result (${fails})`, async () => {
		const root = await mkdtemp(join(tmpdir(), "ark-build-"));
		try {
			await mkdir(join(root, "scripts"));
			const script = new URL("../scripts/build.mjs", import.meta.url);
			await copyFile(script, join(root, "scripts/build.mjs"));
			await writeFile(
				join(root, "package.json"),
				JSON.stringify({
					private: true,
					workspaces: ["packages/one", "packages/two"],
					scripts: { build: manifest.scripts.build },
				}),
			);
			for (const name of ["one", "two"]) {
				const directory = join(root, "packages", name);
				await mkdir(join(directory, "dist"), { recursive: true });
				await writeFile(join(directory, "dist/obsolete.js"), "export const obsolete = true;");
				await writeFile(join(directory, "keep.txt"), "source stays");
				await writeFile(
					join(directory, "package.json"),
					JSON.stringify({
						name: `build-${name}`,
						scripts: { build: "node build.mjs" },
					}),
				);
				await writeFile(
					join(directory, "build.mjs"),
					`
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
writeFileSync("dist/current.js", "export const current = true;");
if (process.env.BUILD_FIXTURE_FAIL === "1") process.exit(19);
`,
				);
			}
			const command = run(process.execPath, [process.env.npm_execpath, "run", "build"], {
				cwd: root,
				env: { ...process.env, BUILD_FIXTURE_FAIL: fails ? "1" : "0" },
			});
			if (fails) await assert.rejects(command, (error) => Number.isInteger(error.code) && error.code > 0);
			else await command;
			for (const name of ["one", "two"]) {
				const directory = join(root, "packages", name);
				await assert.rejects(readFile(join(directory, "dist/obsolete.js")), { code: "ENOENT" });
				assert.equal(await readFile(join(directory, "keep.txt"), "utf8"), "source stays");
				if (!fails)
					assert.equal(await readFile(join(directory, "dist/current.js"), "utf8"), "export const current = true;");
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
}

test("checkout preserves catalog hashes even when Git defaults to CRLF", async () => {
	const root = await mkdtemp(join(tmpdir(), "ark-checkout-"));
	const catalog = Buffer.from('{\n  "model": "example"\n}\n');
	const binary = Buffer.from([0, 13, 10, 26, 255]);
	try {
		await run("git", ["init", "-q", root]);
		await run("git", ["-C", root, "config", "core.autocrlf", "true"]);
		await copyFile(new URL("../.gitattributes", import.meta.url), join(root, ".gitattributes"));
		await writeFile(join(root, "models.json"), catalog);
		await writeFile(join(root, "runtime.wasm"), binary);
		await run("git", ["-C", root, "add", "."]);
		await rm(join(root, "models.json"));
		await rm(join(root, "runtime.wasm"));
		await run("git", ["-C", root, "checkout-index", "--all", "--force"]);
		assert.deepEqual(await readFile(join(root, "models.json")), catalog);
		assert.deepEqual(await readFile(join(root, "runtime.wasm")), binary);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("model data keeps its validated bytes and manifest when replacing compiler output", async () => {
	const root = await mkdtemp(join(tmpdir(), "ark-model-build-"));
	const source = join(root, "src/providers/data"),
		output = join(root, "dist/providers/data");
	const data = Buffer.from('{\n\t"name": "café", "value": 1\n}\n');
	const digest = createHash("sha256").update(data).digest("hex"),
		manifest = Buffer.from(`${JSON.stringify({ files: { "models.json": digest } })}\n`);
	try {
		await mkdir(join(root, "scripts"));
		await mkdir(source, { recursive: true });
		await mkdir(output, { recursive: true });
		await writeFile(join(source, "models.json"), data);
		await writeFile(join(source, ".manifest.json"), manifest);
		await writeFile(join(output, "models.json"), JSON.stringify(JSON.parse(data), null, 4));
		await writeFile(join(output, "obsolete.json"), "{}");
		const script = join(root, "scripts/copy-model-data.mjs");
		await copyFile(new URL("../packages/ai/scripts/copy-model-data.mjs", import.meta.url), script);
		for (let attempt = 0; attempt < 2; attempt++) {
			await run(process.execPath, [script], { cwd: tmpdir() });
			assert.deepEqual((await readdir(output)).sort(), [".manifest.json", "models.json"]);
			assert.deepEqual(await readFile(join(output, ".manifest.json")), manifest);
			const copied = await readFile(join(output, "models.json"));
			assert.deepEqual(copied, data);
			assert.equal(createHash("sha256").update(copied).digest("hex"), digest);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
