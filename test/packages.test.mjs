import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

async function fixture(use) {
	const root = await mkdtemp(join(tmpdir(), "ark-package-boundary-"));
	try {
		const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
		await writeFile(join(root, "package.json"), JSON.stringify(manifest));
		await mkdir(join(root, "scripts"));
		await copyFile(new URL("../scripts/check-packages.mjs", import.meta.url), join(root, "scripts/check-packages.mjs"));
		for (const workspace of manifest.workspaces) {
			await mkdir(join(root, workspace, "src"), { recursive: true });
			await copyFile(new URL(`../${workspace}/package.json`, import.meta.url), join(root, workspace, "package.json"));
		}
		await use(root, () =>
			spawnSync(process.execPath, [join(root, "scripts/check-packages.mjs")], { encoding: "utf8" }),
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

test("the package graph passes its dependency check", async () => {
	await fixture(async (_root, run) => assert.equal(run().status, 0));
});

for (const [owner, dependency] of [
	["core", "ai"],
	["core", "durable"],
]) {
	test(`${owner} cannot import ${dependency} source`, async () => {
		await fixture(async (root, run) => {
			const file = join(root, "packages", owner, "src/forbidden.ts");
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, `import "@ark/${dependency}";`);
			const result = run();
			assert.notEqual(result.status, 0);
			assert.match(result.stderr, new RegExp(`forbidden source dependency @ark/${dependency}`));
		});
	});
}

for (const [owner, dependency, field] of [
	["ai", "durable", "peerDependencies"],
	["core", "durable", "optionalDependencies"],
]) {
	test(`${owner} cannot declare ${dependency} in ${field}`, async () => {
		await fixture(async (root, run) => {
			const file = join(root, "packages", owner, "package.json");
			const manifest = JSON.parse(await readFile(file, "utf8"));
			manifest[field] = { ...manifest[field], [`@ark/${dependency}`]: manifest.version };
			await writeFile(file, JSON.stringify(manifest));
			const result = run();
			assert.notEqual(result.status, 0);
			assert.match(result.stderr, new RegExp(`forbidden ${field} entry @ark/${dependency}`));
		});
	});
}
