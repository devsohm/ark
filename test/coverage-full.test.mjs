import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, open, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { coverageProofs } from "../scripts/coverage-proofs.mjs";

const run = promisify(execFile),
	root = fileURLToPath(new URL("..", import.meta.url));
const location = (line, column = 0, end = column + 1) => ({
	start: { line, column },
	end: { line, column: end },
});
const json = (file, data) => writeFile(file, JSON.stringify(data));
const lifecycleProofs = coverageProofs.filter(
	(proof) =>
		![
			"refresh-loop-error",
			"delta-private-dispatch",
			"import-transaction-adapter",
			"streaming-json-private-root",
			"json-control-character",
			"response-id-splits",
		].includes(proof.id),
);
function measured(file, line) {
	return {
		path: file,
		statementMap: { 0: location(line) },
		s: { 0: 1 },
		fnMap: { 0: { name: "live", decl: location(line), loc: location(line) } },
		f: { 0: 1 },
		branchMap: {
			0: {
				type: "if",
				loc: location(line),
				locations: [location(line), location(line)],
			},
		},
		b: { 0: [1, 1] },
	};
}
const proofCounterId = (proof, index) => {
	const counter = proof.counters[index];
	const first =
		counter.metric === "branches"
			? proof.counters.findIndex(
					(other) =>
						other.metric === "branches" &&
						JSON.stringify([other.start, other.end]) === JSON.stringify([counter.start, counter.end]),
				)
			: index;
	return (
		100 +
		coverageProofs.slice(0, coverageProofs.indexOf(proof)).reduce((sum, prior) => sum + prior.counters.length, 0) +
		first
	);
};
async function fixture() {
	const directory = await mkdtemp(join(tmpdir(), "ark-full-coverage-"));
	for (const folder of [
		"scripts",
		"coverage",
		"packages/core/src/state",
		"packages/sample/src",
		"packages/ai/src/utils",
		"packages/ai/src/auth/oauth",
	])
		await mkdir(join(directory, folder), { recursive: true });
	for (const file of ["coverage-full.mjs", "coverage-proofs.mjs"])
		await copyFile(join(root, "scripts", file), join(directory, "scripts", file));
	await mkdir(join(directory, "node_modules"));
	await symlink(
		join(root, "node_modules/istanbul-lib-coverage"),
		join(directory, "node_modules/istanbul-lib-coverage"),
		process.platform === "win32" ? "junction" : "dir",
	);
	await json(join(directory, "package.json"), {
		workspaces: ["packages/core", "packages/sample", "packages/ai", "packages/durable"],
	});
	const constant = join(directory, "packages/core/src/state/watchable.ts"),
		sample = join(directory, "packages/sample/src/main.ts");
	await copyFile(join(root, "packages/core/src/state/watchable.ts"), constant);
	await writeFile(sample, "export const read = () => 42;\n");
	const data = {
		[constant]: measured(constant, 1),
		[sample]: measured(sample, 1),
	};
	const coverage = join(directory, "coverage/coverage-final.json");
	for (const relative of [
		"packages/core/src/store/import.ts",
		"packages/core/src/store/schema.ts",
		"packages/core/src/sqlite/migrations.ts",
		"packages/core/src/sqlite/index.ts",
	]) {
		const target = join(directory, relative);
		await mkdir(join(target, ".."), { recursive: true });
		await copyFile(join(root, relative), target);
		data[target] = measured(target, 1);
	}
	const adapter = join(directory, "packages/core/src/store/import.ts");
	const diff = join(directory, "packages/core/src/json-changes/diff.ts");
	await mkdir(join(diff, ".."), { recursive: true });
	await copyFile(join(root, "packages/core/src/json-changes/diff.ts"), diff);
	data[diff] = measured(diff, 1);
	data[diff].statementMap[12] = location(381, 3, null);
	data[diff].s[12] = 0;
	data[diff].branchMap[12] = {
		type: "switch",
		loc: { start: { line: 379, column: 1 }, end: { line: 396, column: null } },
		locations: [location(380, 2, null), location(382, 2, null)],
	};
	data[diff].b[12] = [0, 1];
	for (const [id, line, column] of [
		[10, 43, 17],
		[11, 44, 27],
		[12, 45, 34],
		[13, 47, 27],
	]) {
		const loc = location(line, column, null);
		data[adapter].fnMap[id] = { name: "unused adapter method", decl: loc, loc };
		data[adapter].f[id] = 0;
		data[adapter].statementMap[id] = loc;
		data[adapter].s[id] = 0;
	}
	const closeLocation = {
		start: { line: 49, column: 21 },
		end: { line: 51, column: null },
	};
	data[adapter].fnMap[14] = {
		name: "close",
		decl: closeLocation,
		loc: closeLocation,
	};
	data[adapter].f[14] = 0;
	data[adapter].statementMap[14] = location(50, 3, null);
	data[adapter].s[14] = 0;
	const parser = join(directory, "packages/ai/src/utils/streaming-json.ts");
	await copyFile(join(root, "packages/ai/src/utils/streaming-json.ts"), parser);
	data[parser] = measured(parser, 1);
	for (const [id, line, column, left, right, values] of [
		[20, 111, 20, 48, 56, [1, 0]],
		[21, 117, 35, 62, 81, [1, 0]],
	]) {
		data[parser].branchMap[id] = {
			type: "cond-expr",
			loc: location(line, column, null),
			locations: [location(line, left, right), location(line, right, null)],
		};
		data[parser].b[id] = values;
	}
	data[parser].branchMap[22] = {
		type: "if",
		loc: location(266, 1, null),
		locations: [location(266, 1, null), { start: {}, end: {} }],
	};
	data[parser].b[22] = [0, 1];
	data[parser].statementMap[20] = location(266, 31, null);
	data[parser].s[20] = 0;
	const jsonRepair = join(directory, "packages/ai/src/utils/json-parse.ts");
	for (const [file, line, column, end, type] of [[jsonRepair, 17, 16, 76, "binary-expr"]]) {
		await copyFile(join(root, file.slice(directory.length + 1)), file);
		data[file] = measured(file, 1);
		data[file].branchMap[1] = {
			type,
			loc: location(line, column, end),
			locations: [location(line, column, end), { start: {}, end: {} }],
		};
		data[file].b[1] = [1, 0];
	}

	const responseIds = join(directory, "packages/ai/src/api/openai/responses-shared.ts"),
		messageTypes = join(directory, "packages/ai/src/types.ts");
	for (const file of [responseIds, messageTypes]) {
		await mkdir(join(file, ".."), { recursive: true });
		await copyFile(join(root, file.slice(directory.length + 1)), file);
		data[file] = measured(file, 1);
	}
	const responseProof = coverageProofs.find((proof) => proof.id === "response-id-splits");
	assert(responseProof);
	for (const [index, counter] of responseProof.counters.entries()) {
		const loc = { start: counter.start, end: counter.end };
		const kind = index === 3 ? "binary-expr" : "default-arg";
		data[responseIds].branchMap[index + 1] = {
			type: kind,
			loc,
			locations: kind === "default-arg" ? [loc] : [loc, loc],
		};
		data[responseIds].b[index + 1] = kind === "default-arg" ? [0] : [1, 0];
	}

	const refresh = join(directory, "packages/ai/src/auth/oauth/kimi-coding.ts");
	await copyFile(join(root, "packages/ai/src/auth/oauth/kimi-coding.ts"), refresh);
	data[refresh] = measured(refresh, 1);
	data[refresh].branchMap[1] = {
		type: "binary-expr",
		loc: location(122, 7, null),
		locations: [location(122, 7, 15), location(122, 15, null)],
	};
	data[refresh].b[1] = [1, 0];
	for (const proof of lifecycleProofs) {
		for (const source of [proof, ...(proof.dependencies ?? [])]) {
			const target = join(directory, source.file);
			if (data[target]) continue;
			await mkdir(join(target, ".."), { recursive: true });
			await copyFile(join(root, source.file), target);
			if (source.file.endsWith(".ts")) data[target] = measured(target, 1);
		}
		const target = join(directory, proof.file);
		for (const [index, counter] of proof.counters.entries()) {
			const id = proofCounterId(proof, index),
				loc = { start: counter.start, end: counter.end };
			if (counter.metric === "functions") {
				data[target].fnMap[id] = { name: counter.name, decl: loc, loc };
				data[target].f[id] = 0;
			} else if (counter.metric === "statements") {
				data[target].statementMap[id] = loc;
				data[target].s[id] = 0;
			} else {
				const arms = Math.max(
					2,
					...proof.counters.flatMap((other, otherIndex) =>
						other.metric === "branches" && proofCounterId(proof, otherIndex) === id ? [other.arm + 1] : [],
					),
				);
				data[target].branchMap[id] ??= {
					type: arms > 2 ? "switch" : "binary-expr",
					loc,
					locations: Array.from({ length: arms }, () => loc),
				};
				data[target].b[id] ??= Array.from({ length: arms }, () => 1);
				data[target].b[id][counter.arm] = 0;
			}
		}
	}
	await json(coverage, data);
	return {
		directory,
		constant,
		sample,
		adapter,
		diff,
		parser,
		jsonRepair,
		responseIds,
		messageTypes,
		refresh,
		data,
		coverage,
		command: join(directory, "scripts/coverage-full.mjs"),
	};
}

test("the full gate reports reviewed exceptions while retaining raw coverage", async () => {
	const f = await fixture();
	try {
		const before = await readFile(f.coverage, "utf8");
		await run(process.execPath, [f.command]);
		const report = JSON.parse(await readFile(join(f.directory, "coverage/full-coverage.json")));
		const modules = Object.keys(f.data).length;
		assert.equal(report.passed, true);
		assert.equal(report.measuredModules, modules);
		assert.equal(report.raw.total.functions.total, modules + 8);
		assert.equal(report.raw.total.functions.covered, modules);
		assert.equal(report.adjusted.total.functions.total, modules);
		assert.deepEqual(
			report.exemptions
				.filter((item) => item.metric === "functions")
				.map((item) => item.name)
				.sort(),
			[
				"report callback on a constant consumer watch",
				"native export generator return rejection",
				"document commit detacher before synchronous registration",
				"import adapter exec",
				"import adapter run",
				"import adapter runCounted",
				"import adapter all",
				"import adapter close",
			].sort(),
		);
		assert.deepEqual(report.missing, {
			lines: 0,
			branches: 0,
			functions: 0,
			statements: 0,
		});
		assert.equal(
			report.exemptions.length,
			coverageProofs.reduce((total, proof) => total + proof.counters.length, 0),
		);
		for (const metrics of Object.values(report.adjusted.packages))
			for (const metric of ["lines", "branches", "functions", "statements"]) assert.equal(metrics[metric].pct, 100);
		assert.equal(await readFile(f.coverage, "utf8"), before);
		assert.match(
			await readFile(join(f.directory, "coverage/full-coverage.md"), "utf8"),
			/Raw coverage files are unchanged/,
		);
	} finally {
		await rm(f.directory, { recursive: true, force: true });
	}
});

for (const metric of ["s", "f", "b"])
	test(`the gate still fails for an unapproved ${metric} gap in another package`, async () => {
		const f = await fixture();
		try {
			if (metric === "b") f.data[f.sample].b[0][1] = 0;
			else f.data[f.sample][metric][0] = 0;
			await json(f.coverage, f.data);
			await assert.rejects(run(process.execPath, [f.command]), (error) => error.code === 1);
			const report = JSON.parse(await readFile(join(f.directory, "coverage/full-coverage.json")));
			assert.equal(report.passed, false);
			assert.equal(
				report.exemptions.length,
				coverageProofs.reduce((total, proof) => total + proof.counters.length, 0),
			);
			assert.equal(report.missing[metric === "s" ? "statements" : metric === "f" ? "functions" : "branches"], 1);
		} finally {
			await rm(f.directory, { recursive: true, force: true });
		}
	});

for (const proof of lifecycleProofs)
	for (const { defect, index } of [
		{ defect: "source changed", index: 0 },
		...proof.counters.map((_, index) => ({
			defect: "counter executed",
			index,
		})),
	])
		test(`${proof.id} rejects ${defect} (${index})`, async () => {
			const f = await fixture();
			try {
				await run(process.execPath, [f.command]);
				const target = join(f.directory, proof.file);
				if (defect === "source changed") await writeFile(target, "changed");
				else {
					const counter = proof.counters[index],
						id = proofCounterId(proof, index);
					if (counter.metric === "functions") f.data[target].f[id] = 1;
					else if (counter.metric === "statements") f.data[target].s[id] = 1;
					else f.data[target].b[id][counter.arm] = 1;
					await json(f.coverage, f.data);
				}
				await assert.rejects(
					run(process.execPath, [f.command]),
					defect === "source changed" ? /source changed/ : /counter executed/,
				);
				await assert.rejects(readFile(join(f.directory, "coverage/full-coverage.json")), { code: "ENOENT" });
			} finally {
				await rm(f.directory, { recursive: true, force: true });
			}
		});

for (const id of [
	"jsonl-private-replay-error-objects",
	"task-graph-validated-conversation-owner",
	"deferred-private-prepared-adoption",
	"inbox-stable-position-selection",
	"deferred-hold-conversation-scope",
	"transaction-private-owner-presence",
	"transaction-private-held-eligibility",
	"transaction-private-copy-scope",
	"transaction-private-held-scope",
	"transaction-private-held-publication",
	"generation-private-planned-models",
	"line-scanner-private-selected-range",
	"runtime-default-client-identity",
	"edit-committed-diff-first-change",
	"validator-resolved-reference-traversal",
	"sqlite-initial-schema-version",
	"completions-single-grammar-close",
	"anthropic-strict-error-inheritance",
	"delta-raw-array-layout",
	"delta-insertion-plan-spans",
	"delta-unordered-plan-permutation",
	"completions-private-cache-content",
	"repaired-streaming-json-null-result",
	"anthropic-final-block-variants",
	"completions-final-block-variants",
	"memory-live-document-bases",
	"memory-write-variants",
	"catalog-generation-timestamp",
	"kimi-native-json-credential-errors",
	"document-initial-commit-detach",
	"constant-watch-report",
	"store-export-native-return",
	"shell-private-serialized-write-admission",
	"transcript-covered-gap-split-boundary",
])
	test(`${id} rejects each changed dependency`, async () => {
		const proof = coverageProofs.find((item) => item.id === id);
		assert(proof);
		const f = await fixture();
		try {
			for (const dependency of proof.dependencies) {
				const target = join(f.directory, dependency.file),
					source = await readFile(target),
					original = await readFile(join(root, dependency.file));
				await writeFile(target, "changed");
				assert.deepEqual(await readFile(join(root, dependency.file)), original);
				await assert.rejects(run(process.execPath, [f.command]), (error) => error.code === 1);
				await writeFile(target, source);
				await run(process.execPath, [f.command]);
			}
		} finally {
			await rm(f.directory, { recursive: true, force: true });
		}
	});

test("an open regular file retains its kind and contents after its pathname is replaced and removed", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-file-kind-"));
	const original = join(directory, "original");
	const moved = join(directory, "moved");
	await writeFile(original, "original contents");
	const handle = await open(original, "r");
	try {
		const before = await handle.stat();
		expectRegular(before);
		await rename(original, moved);
		await writeFile(original, "replacement contents");
		await unlink(moved);
		const after = await handle.stat();
		expectRegular(after);
		assert.equal(after.ino, before.ino);
		assert.equal(after.size, Buffer.byteLength("original contents"));
		assert.equal(await handle.readFile("utf8"), "original contents");
		assert.equal(await readFile(original, "utf8"), "replacement contents");
	} finally {
		await handle.close();
		await rm(directory, { recursive: true, force: true });
	}
	function expectRegular(stat) {
		assert.equal(stat.isFile(), true);
		assert.equal(stat.isDirectory(), false);
		assert.equal(stat.isSymbolicLink(), false);
	}
});

test("a queued native generator return succeeds after the preceding next rejects", async () => {
	const release = Promise.withResolvers(),
		failure = new Error("The pending archive read failed");
	let finalized = 0;
	async function* archive() {
		try {
			yield { kind: "manifest" };
			await release.promise;
			throw failure;
		} finally {
			finalized++;
		}
	}
	const iterator = archive();
	assert.deepEqual(await iterator.next(), {
		done: false,
		value: { kind: "manifest" },
	});
	const pending = iterator.next(),
		returned = iterator.return();
	release.resolve();
	await assert.rejects(pending, (error) => error === failure);
	assert.deepEqual(await returned, { done: true, value: undefined });
	assert.deepEqual(await iterator.return(), { done: true, value: undefined });
	assert.equal(finalized, 1);
});

for (const [scenario, message] of [
	["changed source", /source changed/],
	["executed target", /counter executed/],
	["missing proof counter", /missing or ambiguous/],
	["ambiguous proof counter", /missing or ambiguous/],
	["missing module", /every runtime source/],
	["negative count", /Invalid coverage counter/],
	["incomplete map", /Counter map mismatch/],
	["incomplete branch", /Branch counter map mismatch/],
	["changed import schema", /source changed/],
	["executed import adapter", /counter executed/],
	["changed diff dispatcher", /source changed/],
	["executed root replacement cost", /counter executed/],
	["changed refresh loop", /source changed/],
	["executed refresh fallback", /counter executed/],
	["changed ID converter", /source changed/],
	["changed ID contract", /source changed/],
	["executed ID fallback 0", /counter executed/],
	["executed ID fallback 1", /counter executed/],
	["executed ID fallback 2", /counter executed/],
	["executed ID fallback 3", /counter executed/],
	["changed character caller", /source changed/],
	["executed character fallback", /counter executed/],
	["changed parser invariants", /source changed/],
	["executed parser root fallback", /counter executed/],
	["executed parser root return", /counter executed/],
])
	test(`invalid coverage rejects ${scenario} and removes an earlier passing report`, async () => {
		const f = await fixture();
		try {
			await run(process.execPath, [f.command]);
			const constantProof = lifecycleProofs.find((proof) => proof.id === "constant-watch-report");
			assert(constantProof);
			const constantCounter = proofCounterId(constantProof, 0);
			if (scenario === "changed source") await writeFile(f.constant, (await readFile(f.constant, "utf8")) + "\n");
			if (scenario === "executed target") f.data[f.constant].f[constantCounter] = 1;
			if (scenario === "missing proof counter") {
				delete f.data[f.constant].f[constantCounter];
				delete f.data[f.constant].fnMap[constantCounter];
			}
			if (scenario === "ambiguous proof counter") {
				f.data[f.constant].fnMap[18] = f.data[f.constant].fnMap[constantCounter];
				f.data[f.constant].f[18] = 0;
			}
			if (scenario === "missing module") delete f.data[f.sample];
			if (scenario === "negative count") f.data[f.sample].s[0] = -1;
			if (scenario === "incomplete map") delete f.data[f.sample].s[0];
			if (scenario === "incomplete branch") f.data[f.sample].b[0].pop();
			if (scenario === "changed import schema")
				await writeFile(join(f.directory, "packages/core/src/store/schema.ts"), "changed");
			if (scenario === "executed import adapter") f.data[f.adapter].f[10] = 1;
			if (scenario === "changed diff dispatcher") await writeFile(f.diff, "changed");
			if (scenario === "executed root replacement cost") f.data[f.diff].s[12] = 1;
			if (scenario === "changed refresh loop") await writeFile(f.refresh, "changed");
			if (scenario === "executed refresh fallback") f.data[f.refresh].b[1][1] = 1;
			if (scenario === "changed ID converter") await writeFile(f.responseIds, "changed");
			if (scenario === "changed ID contract") await writeFile(f.messageTypes, "changed");
			for (let index = 0; index < 4; index++)
				if (scenario === "executed ID fallback " + index) f.data[f.responseIds].b[index + 1][index === 3 ? 1 : 0] = 1;

			if (scenario === "changed character caller") await writeFile(f.jsonRepair, "changed");
			if (scenario === "executed character fallback") f.data[f.jsonRepair].b[1][1] = 1;
			if (scenario === "changed parser invariants") await writeFile(f.parser, "changed");
			if (scenario === "executed parser root fallback") f.data[f.parser].b[20][1] = 1;
			if (scenario === "executed parser root return") f.data[f.parser].s[20] = 1;
			await json(f.coverage, f.data);
			await assert.rejects(run(process.execPath, [f.command]), message);
			await assert.rejects(readFile(join(f.directory, "coverage/full-coverage.json")), { code: "ENOENT" });
			await assert.rejects(readFile(join(f.directory, "coverage/full-coverage.md")), { code: "ENOENT" });
		} finally {
			await rm(f.directory, { recursive: true, force: true });
		}
	});
