import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { type BinaryReader, type FileChange } from "../src/environments/index.ts";
import { createEnvConformance, createExpectAssertions } from "../src/conformance/index.ts";

function check(env: NodeExecutionEnv, name: string) {
	const selected = createEnvConformance({
		assertions: createExpectAssertions(expect),
		withEnv: (use) => use(env),
		symlinks: false,
	}).find((item) => item.name === name);
	if (!selected) throw new Error(`Missing conformance case ${name}`);
	return selected;
}

test("the checker refuses a binary-reader adapter that opens a directory successfully", async () => {
	const root = await mkdtemp(join(tmpdir(), "ark-open-check-")),
		env = new NodeExecutionEnv({ cwd: root }),
		readers: BinaryReader[] = [];
	const open = env.openBinaryReader.bind(env);
	vi.spyOn(env, "openBinaryReader").mockImplementation(async (path, ...args) => {
		const result = await open(path === "dir" ? "file" : path, ...args);
		if (result.ok) readers.push(result.value);
		return result;
	});
	try {
		await expect(
			check(env, "binary reader refuses directories, missing files and aborted opens").run(),
		).rejects.toThrow();
		expect(readers).toHaveLength(1);
	} finally {
		for (const reader of readers) await reader.close(context);
		vi.restoreAllMocks();
		await env.cleanup(context);
		await rm(root, { recursive: true, force: true });
	}
});

test("the directory checker follows an empty page that is not the end of enumeration", async () => {
	const root = await mkdtemp(join(tmpdir(), "ark-page-check-")),
		env = new NodeExecutionEnv({ cwd: root });
	let pages = 0;
	const open = env.openDirReader.bind(env);
	vi.spyOn(env, "openDirReader").mockImplementation(async (...args) => {
		const result = await open(...args);
		if (!result.ok) return result;
		const next = result.value.next.bind(result.value);
		vi.spyOn(result.value, "next").mockImplementation(async (...args) =>
			++pages === 1 ? { ok: true, value: { entries: [], done: false } } : next(...args),
		);
		return result;
	});
	try {
		await check(env, "directory reader skips entries removed during enumeration").run();
		expect(pages).toBeGreaterThan(1);
	} finally {
		vi.restoreAllMocks();
		await env.cleanup(context);
		await rm(root, { recursive: true, force: true });
	}
});

test("excluded-path checks tolerate overflow notifications alongside ordinary watch events", async () => {
	const root = await mkdtemp(join(tmpdir(), "ark-overflow-check-")),
		env = new NodeExecutionEnv({ cwd: root });
	const watch = env.watch.bind(env);
	vi.spyOn(env, "watch").mockImplementation(async (targets, notify, ctx) => {
		const result = await watch(targets, notify, ctx);
		if (result.ok) notify({ kind: "overflow" });
		return result;
	});
	try {
		await check(env, "watch skips excluded entries and reports a rename out of them").run();
	} finally {
		vi.restoreAllMocks();
		await env.cleanup(context);
		await rm(root, { recursive: true, force: true });
	}
});

test("watch conformance accepts a Windows-style ancestor notification", async () => {
	const root = await mkdtemp(join(tmpdir(), "ark-parent-watch-check-")),
		env = new NodeExecutionEnv({ cwd: root });
	const absolute = env.absolutePath.bind(env),
		watch = env.watch.bind(env);
	const windows = (path: string) => `C:\\ark${path.slice(root.length).replaceAll("/", "\\")}`;
	vi.spyOn(env, "absolutePath").mockImplementation(async (...args) => {
		const result = await absolute(...args);
		return result.ok ? { ok: true, value: windows(result.value) } : result;
	});
	const observed: FileChange[] = [];
	vi.spyOn(env, "watch").mockImplementation((targets, notify, ctx) =>
		watch(
			targets,
			(change) => {
				const mapped: FileChange =
					change.kind === "paths"
						? { kind: "paths", paths: change.paths.map((path) => windows(dirname(path))) }
						: change;
				observed.push(mapped);
				notify(mapped);
			},
			ctx,
		),
	);
	try {
		await check(env, "watch reports a missing target whose ancestors are created").run();
		expect(
			observed.some((change) => change.kind === "paths" && change.paths.some((path) => path.startsWith("C:\\ark\\"))),
		).toBe(true);
	} finally {
		vi.restoreAllMocks();
		await env.cleanup(context);
		await rm(root, { recursive: true, force: true });
	}
});
