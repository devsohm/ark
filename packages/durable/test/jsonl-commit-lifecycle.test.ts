import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { FileError } from "../src/environments/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { JsonlStorage, JsonlStoragePoisonedError } from "../src/storage/jsonl/index.ts";
import { openNodeJsonlStorage } from "../src/storage/jsonl/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import {
	ROOT_CONVERSATION_ID,
	type DocumentId,
	type Seq,
	type StorageWrite,
	type TaskId,
	type TaskRecord,
} from "../src/types.ts";

test.each(["join", "append", "flush", "thrown value"] as const)(
	"a sidecar %s failure leaves the preceding document commit recoverable",
	async (operation) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-sidecar-failure-"));
		const failure = new FileError("permission_denied", "sidecar refused");
		let armed = false;
		class Files extends NodeExecutionEnv {
			override async joinPath(
				...args: Parameters<NodeExecutionEnv["joinPath"]>
			): ReturnType<NodeExecutionEnv["joinPath"]> {
				if (armed && operation === "join" && args[0].at(-1)?.startsWith("doc-")) return { ok: false, error: failure };
				return super.joinPath(...args);
			}
			override async appendFile(
				...args: Parameters<NodeExecutionEnv["appendFile"]>
			): ReturnType<NodeExecutionEnv["appendFile"]> {
				if (armed && basename(args[0]).startsWith("doc-")) {
					if (operation === "append") return { ok: false, error: failure };
					if (operation === "thrown value") throw "sidecar write interrupted";
				}
				return super.appendFile(...args);
			}
			override async flushFile(
				...args: Parameters<NodeExecutionEnv["flushFile"]>
			): ReturnType<NodeExecutionEnv["flushFile"]> {
				if (armed && operation === "flush" && basename(args[0]).startsWith("doc-"))
					return { ok: false, error: failure };
				return super.flushFile(...args);
			}
		}
		const storage = await JsonlStorage.open(directory, new Files({ cwd: directory }), context, { fsync: true });
		try {
			const id = await storage.mintId<DocumentId>();
			await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: { id, kind: "settings", scope: { kind: "session" } },
						content: { kind: "base", version: 1, value: { count: 1 } },
					},
				],
				context,
			);
			const main = await readFile(join(directory, "main.jsonl"), "utf8");
			armed = true;
			const receipts: Seq[] = [];
			await expect(
				storage.commit(
					[[{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 2 } } }]],
					(_index, seq) => receipts.push(seq),
					context,
				),
			).rejects.toBeInstanceOf(JsonlStoragePoisonedError);
			expect(receipts).toEqual([]);
			await expect(storage.document(id, "current", context)).rejects.toBeInstanceOf(JsonlStoragePoisonedError);
			expect(await readFile(join(directory, "main.jsonl"), "utf8")).toBe(main);
			armed = false;
			await storage.close(context);
			const recovered = await openNodeJsonlStorage(directory, context);
			try {
				expect((await recovered.document(id, "current", context))?.value).toEqual({ count: 1 });
				await commitWrites(
					recovered,
					[{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 3 } } }],
					context,
				);
				expect((await recovered.document(id, "current", context))?.value).toEqual({ count: 3 });
			} finally {
				await recovered.close(context);
			}
		} finally {
			armed = false;
			await storage.close(context);
			await rm(directory, { recursive: true, force: true });
		}
	},
);

test.each(["main flush", "destination", "temporary path", "temporary write", "temporary flush"] as const)(
	"failed %s during reclamation keeps the acknowledged replacement recoverable",
	async (operation) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-journal-reclaim-"));
		const failure = new FileError("permission_denied", "reclamation refused");
		let armed = false,
			appended = false;
		class Files extends NodeExecutionEnv {
			override async appendFile(
				...args: Parameters<NodeExecutionEnv["appendFile"]>
			): ReturnType<NodeExecutionEnv["appendFile"]> {
				const result = await super.appendFile(...args);
				if (armed && result.ok && basename(args[0]) === "main.jsonl") appended = true;
				return result;
			}
			override async joinPath(
				...args: Parameters<NodeExecutionEnv["joinPath"]>
			): ReturnType<NodeExecutionEnv["joinPath"]> {
				const name = args[0].at(-1) ?? "";
				if (
					appended &&
					((operation === "destination" && /^doc-\d+\.jsonl$/.test(name)) ||
						(operation === "temporary path" && name.endsWith(".reclaim")))
				)
					return { ok: false, error: failure };
				return super.joinPath(...args);
			}
			override async writeFile(
				...args: Parameters<NodeExecutionEnv["writeFile"]>
			): ReturnType<NodeExecutionEnv["writeFile"]> {
				if (armed && operation === "temporary write" && args[0].endsWith(".reclaim"))
					return { ok: false, error: failure };
				return super.writeFile(...args);
			}
			override async flushFile(
				...args: Parameters<NodeExecutionEnv["flushFile"]>
			): ReturnType<NodeExecutionEnv["flushFile"]> {
				if (
					armed &&
					((operation === "main flush" && basename(args[0]) === "main.jsonl") ||
						(operation === "temporary flush" && args[0].endsWith(".reclaim")))
				)
					return { ok: false, error: failure };
				return super.flushFile(...args);
			}
		}
		const storage = await JsonlStorage.open(directory, new Files({ cwd: directory }), context, { fsync: true });
		try {
			const id = await storage.mintId<DocumentId>();
			await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: { id, kind: "settings", scope: { kind: "session" } },
						content: { kind: "base", version: 1, value: { count: 1 } },
					},
				],
				context,
			);
			armed = true;
			const writes: StorageWrite[] = [
				{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 2 } } },
			];
			expect(await commitWrites(storage, writes, context)).toBe(2);
			expect((await storage.document(id, "current", context))?.value).toEqual({ count: 2 });
			armed = false;
			await storage.close(context);
			const recovered = await openNodeJsonlStorage(directory, context);
			try {
				expect((await recovered.document(id, "current", context))?.value).toEqual({ count: 2 });
			} finally {
				await recovered.close(context);
			}
		} finally {
			armed = false;
			await storage.close(context);
			await rm(directory, { recursive: true, force: true });
		}
	},
);

test("a failed unconfirmed-tail truncation preserves the sidecar until a later writable open repairs it", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-sidecar-tail-"));
	const path = join(directory, "doc-2.jsonl");
	const text =
		JSON.stringify({
			format: 1,
			type: "record",
			seq: 1,
			ordinal: 0,
			payload: { type: "document", id: 2, content: { kind: "base", version: 1, value: { count: 1 } } },
		}) + "\n";
	class Files extends NodeExecutionEnv {
		override async truncateFile(
			...args: Parameters<NodeExecutionEnv["truncateFile"]>
		): ReturnType<NodeExecutionEnv["truncateFile"]> {
			return { ok: false, error: new FileError("permission_denied", "tail retained", args[0]) };
		}
	}
	try {
		await writeFile(path, text);
		await expect(JsonlStorage.open(directory, new Files({ cwd: directory }), context)).rejects.toMatchObject({
			cause: { message: "tail retained" },
		});
		expect(await readFile(path, "utf8")).toBe(text);
		const storage = await openNodeJsonlStorage(directory, context);
		try {
			expect(await readFile(path, "utf8")).toBe("");
		} finally {
			await storage.close(context);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("a grouped commit confirms each replacement in order and retains only the latest current-only base", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-grouped-sidecar-"));
	const storage = await openNodeJsonlStorage(directory, context);
	try {
		const id = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id, kind: "latest", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { count: 1 } },
				},
			],
			context,
		);
		const receipts: { index: number; seq: Seq }[] = [];
		const result = await storage.commit(
			[2, 3].map((count): StorageWrite[] => [
				{ type: "document.change", id, content: { kind: "base", version: 1, value: { count } } },
			]),
			(index, seq) => receipts.push({ index, seq }),
			context,
		);
		expect(result).toEqual({ kind: "stored", stored: 2 });
		expect(receipts).toEqual([
			{ index: 0, seq: 2 },
			{ index: 1, seq: 3 },
		]);
		const sidecar = (await readFile(join(directory, `doc-${id}.jsonl`), "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(sidecar).toEqual([
			{
				format: 1,
				type: "record",
				seq: 3,
				ordinal: 0,
				payload: { type: "document", id, content: { kind: "base", version: 1, value: { count: 3 } } },
			},
		]);
		await storage.close(context);
		const recovered = await openNodeJsonlStorage(directory, context);
		try {
			expect((await recovered.document(id, "current", context))?.value).toEqual({ count: 3 });
		} finally {
			await recovered.close(context);
		}
	} finally {
		await storage.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test.each(["document", "task"] as const)(
	"a retained %s sidecar is reclaimed on reopen after its owner ends",
	async (kind) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-ended-sidecar-"));
		let retain = false;
		class Files extends NodeExecutionEnv {
			override async remove(...args: Parameters<NodeExecutionEnv["remove"]>): ReturnType<NodeExecutionEnv["remove"]> {
				if (retain && /(?:doc|task)-\d+\.jsonl$/.test(args[0]))
					return { ok: false, error: new FileError("permission_denied", "retain ended sidecar") };
				return super.remove(...args);
			}
		}
		const storage = await JsonlStorage.open(directory, new Files({ cwd: directory }), context);
		try {
			await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
			const id = await storage.mintId<DocumentId>(),
				taskId = await storage.mintId<TaskId<null>>();
			const task = {
				id: taskId,
				conversationId: ROOT_CONVERSATION_ID,
				kind: "retained-task",
				version: 1,
				input: null,
				background: false,
				abortRequested: false,
				state: { status: "pending", checkpoint: { phase: "run" } },
			} satisfies TaskRecord<null, { phase: string }, null>;
			await commitWrites(
				storage,
				kind === "document"
					? [
							{
								type: "document.create",
								record: { id, kind: "latest", scope: { kind: "session" } },
								content: { kind: "base", version: 1, value: { count: 1 } },
							},
						]
					: [{ type: "task", value: task }],
				context,
			);
			const path = join(directory, kind === "document" ? `doc-${id}.jsonl` : `task-${taskId}.jsonl`);
			retain = true;
			await commitWrites(
				storage,
				kind === "document"
					? [{ type: "document.retire", id }]
					: [
							{
								type: "task",
								value: { ...task, state: { status: "terminal", outcome: { status: "completed", result: null } } },
							},
						],
				context,
			);
			expect((await readFile(path)).length).toBeGreaterThan(0);
			retain = false;
			await storage.close(context);
			const recovered = await openNodeJsonlStorage(directory, context);
			try {
				if (kind === "document") expect(await recovered.document(id, "current", context)).toBeUndefined();
				else
					expect((await recovered.task(taskId, context))?.state).toEqual({
						status: "terminal",
						outcome: { status: "completed", result: null },
					});
				await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
			} finally {
				await recovered.close(context);
			}
		} finally {
			retain = false;
			await storage.close(context);
			await rm(directory, { recursive: true, force: true });
		}
	},
);

test("an unencodable JSON entry does not poison storage or consume a commit sequence", () => {
	const output = execFileSync(
		process.execPath,
		[
			"--max-old-space-size=2048",
			"--conditions=source",
			fileURLToPath(new URL("../../../test/fixtures/jsonl-encoding-boundary.mjs", import.meta.url)),
			fileURLToPath(new URL("../../..", import.meta.url)),
		],
		{ encoding: "utf8", timeout: 30_000 },
	);
	expect(output).toBe("json-encoding-boundary: passed\n");
}, 35_000);
