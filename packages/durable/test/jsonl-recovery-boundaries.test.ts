import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { FileError } from "../src/environments/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { JsonlCorruptionError, JsonlStorage } from "../src/storage/jsonl/index.ts";
import { openNodeJsonlStorage } from "../src/storage/jsonl/node.ts";

const marker = (seq: number, writes: unknown[] = []) => ({ format: 1, type: "commit", seq, writes });
const create = {
	type: "document.create",
	record: { id: 2, kind: "recovery-note", scope: { kind: "session" } },
	ordinal: 0,
};
const document = (id = 2) => ({ type: "document", id, content: { kind: "base", version: 1, value: { n: 1 } } });
const task = (id = 3) => ({ type: "task", value: { id, state: { status: "pending", checkpoint: { phase: "run" } } } });
const sidecar = (seq: number, ordinal: number, payload: unknown = document()) => ({
	format: 1,
	type: "record",
	seq,
	ordinal,
	payload,
});
const lines = (records: unknown[]) => records.map((record) => JSON.stringify(record) + "\n").join("");

test.each([
	{ name: "duplicate commit sequence", main: [marker(1), marker(1)], sidecars: {} },
	{ name: "decreasing commit sequence", main: [marker(2), marker(1)], sidecars: {} },
	{ name: "decreasing sidecar ordinal", main: [], sidecars: { "doc-2.jsonl": [sidecar(1, 1), sidecar(1, 0)] } },
	{ name: "decreasing sidecar sequence", main: [], sidecars: { "doc-2.jsonl": [sidecar(2, 0), sidecar(1, 0)] } },
	{ name: "duplicate sidecar record", main: [], sidecars: { "doc-2.jsonl": [sidecar(1, 0), sidecar(1, 0)] } },
	{
		name: "duplicate confirmation",
		main: [marker(1, [create, { type: "document.change", id: 2, ordinal: 0 }])],
		sidecars: { "doc-2.jsonl": [sidecar(1, 0)] },
	},
	{
		name: "task confirms document payload",
		main: [marker(1, [{ type: "task.sidecar", id: 3, ordinal: 0 }])],
		sidecars: { "task-3.jsonl": [sidecar(1, 0, document(3))] },
	},
	{
		name: "task confirms another task",
		main: [marker(1, [{ type: "task.sidecar", id: 3, ordinal: 0 }])],
		sidecars: { "task-3.jsonl": [sidecar(1, 0, task(4))] },
	},
	{
		name: "document confirms task payload",
		main: [marker(1, [create])],
		sidecars: { "doc-2.jsonl": [sidecar(1, 0, task())] },
	},
	{
		name: "document confirms another document",
		main: [marker(1, [create])],
		sidecars: { "doc-2.jsonl": [sidecar(1, 0, document(4))] },
	},
	{
		name: "document creation confirms a delta",
		main: [marker(1, [create])],
		sidecars: {
			"doc-2.jsonl": [sidecar(1, 0, { type: "document", id: 2, content: { kind: "delta", version: 1, ops: [] } })],
		},
	},
	{
		name: "committed change has no document",
		main: [marker(1, [{ type: "document.change", id: 2, ordinal: 0 }])],
		sidecars: { "doc-2.jsonl": [sidecar(1, 0)] },
	},
	{
		name: "confirmed record follows unconfirmed data",
		main: [marker(2, [create])],
		sidecars: { "doc-2.jsonl": [sidecar(1, 0), sidecar(2, 0)] },
	},
])("a complete $name is corruption and its bytes are preserved", async ({ main, sidecars }) => {
	const directory = await mkdtemp(join(tmpdir(), "ark-journal-recovery-"));
	const files = { "main.jsonl": main, ...sidecars };
	try {
		for (const [name, records] of Object.entries(files)) {
			if (records) await writeFile(join(directory, name), lines(records));
		}
		await expect(openNodeJsonlStorage(directory, context)).rejects.toBeInstanceOf(JsonlCorruptionError);
		for (const [name, records] of Object.entries(files)) {
			if (records) expect(await readFile(join(directory, name), "utf8")).toBe(lines(records));
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("a writable journal repairs only an incomplete last line", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-journal-tail-")),
		path = join(directory, "main.jsonl");
	const committed = lines([marker(1)]);
	try {
		await writeFile(path, committed + '{"format":1,"type":"commit"');
		const storage = await openNodeJsonlStorage(directory, context);
		try {
			expect(await readFile(path, "utf8")).toBe(committed);
		} finally {
			await storage.close(context);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test.each(["resolve", "mkdir", "join", "read", "truncate"] as const)(
	"journal open reports a failed %s operation without discarding data",
	async (operation) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-journal-io-")),
			path = join(directory, "main.jsonl");
		const failure = new FileError("permission_denied", "journal I/O refused", path);
		class Files extends NodeExecutionEnv {
			override absolutePath(
				...args: Parameters<NodeExecutionEnv["absolutePath"]>
			): ReturnType<NodeExecutionEnv["absolutePath"]> {
				return operation === "resolve" ? Promise.resolve({ ok: false, error: failure }) : super.absolutePath(...args);
			}
			override createDir(
				...args: Parameters<NodeExecutionEnv["createDir"]>
			): ReturnType<NodeExecutionEnv["createDir"]> {
				return operation === "mkdir" ? Promise.resolve({ ok: false, error: failure }) : super.createDir(...args);
			}
			override joinPath(...args: Parameters<NodeExecutionEnv["joinPath"]>): ReturnType<NodeExecutionEnv["joinPath"]> {
				return operation === "join" ? Promise.resolve({ ok: false, error: failure }) : super.joinPath(...args);
			}
			override readBinaryFile(
				...args: Parameters<NodeExecutionEnv["readBinaryFile"]>
			): ReturnType<NodeExecutionEnv["readBinaryFile"]> {
				return operation === "read" ? Promise.resolve({ ok: false, error: failure }) : super.readBinaryFile(...args);
			}
			override truncateFile(
				...args: Parameters<NodeExecutionEnv["truncateFile"]>
			): ReturnType<NodeExecutionEnv["truncateFile"]> {
				return operation === "truncate" ? Promise.resolve({ ok: false, error: failure }) : super.truncateFile(...args);
			}
		}
		const text = lines([marker(1)]) + '{"torn":';
		try {
			await writeFile(path, text);
			await expect(JsonlStorage.open(directory, new Files({ cwd: directory }), context)).rejects.toMatchObject({
				cause: failure,
			});
			expect(await readFile(path, "utf8")).toBe(text);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);
