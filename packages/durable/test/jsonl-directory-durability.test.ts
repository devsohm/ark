import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { BACKGROUND_CONTEXT as context, type Context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { FileError } from "../src/environments/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { JsonlStorage, JsonlStoragePoisonedError } from "../src/storage/jsonl/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import type { DocumentId } from "../src/types.ts";

class RecordedFiles extends NodeExecutionEnv {
	readonly events: string[] = [];
	refuseDirectory = false;
	async flushDir(path: string, ctx: Context) {
		this.events.push(`directory:${path}`);
		if (this.refuseDirectory)
			return { ok: false as const, error: new FileError("permission_denied", "directory refused", path) };
		return super.flushDir(path, ctx);
	}
	override async flushFile(...args: Parameters<NodeExecutionEnv["flushFile"]>) {
		this.events.push(`file:${basename(args[0])}`);
		return super.flushFile(...args);
	}
	override async appendFile(...args: Parameters<NodeExecutionEnv["appendFile"]>) {
		this.events.push(`append:${basename(args[0])}`);
		return super.appendFile(...args);
	}
}

test.each(["exists", "parent-join", "parent-resolution", "parent-flush", "root", "main-create", "main-flush"])(
	"a writable JSONL open reports directory setup failures before admitting work: %s",
	async (fault) => {
		const parent = await mkdtemp(join(tmpdir(), "ark-directory-fault-"));
		const directory = fault.startsWith("main") ? parent : join(parent, "new");
		const files = new RecordedFiles({ cwd: parent });
		const failure = { ok: false as const, error: new FileError("permission_denied", "setup refused", directory) };
		try {
			if (fault === "exists") vi.spyOn(files, "exists").mockResolvedValue(failure);
			if (fault === "parent-join") vi.spyOn(files, "joinPath").mockResolvedValue(failure);
			if (fault === "parent-resolution") {
				const resolve = files.absolutePath.bind(files);
				vi.spyOn(files, "absolutePath").mockImplementationOnce(resolve).mockResolvedValueOnce(failure);
			}
			if (fault === "parent-flush" || fault === "main-flush") files.refuseDirectory = true;
			if (fault === "main-create") vi.spyOn(files, "appendFile").mockResolvedValue(failure);
			if (fault === "root") {
				vi.spyOn(files, "exists").mockResolvedValue({ ok: true, value: false });
				vi.spyOn(files, "joinPath").mockResolvedValue({ ok: true, value: directory });
				vi.spyOn(files, "createDir").mockResolvedValue(failure);
			}
			await expect(JsonlStorage.open(directory, files, context, { fsync: true })).rejects.toThrow(/JSONL .*failed:/);
		} finally {
			vi.restoreAllMocks();
			await rm(parent, { recursive: true, force: true });
		}
	},
);

test("synchronous JSONL opening persists newly created directory names and main before committing", async () => {
	const parent = await mkdtemp(join(tmpdir(), "ark-directory-durability-"));
	const directory = join(parent, "nested", "session");
	const files = new RecordedFiles({ cwd: parent });
	try {
		const storage = await JsonlStorage.open(directory, files, context, { fsync: true });
		try {
			expect(files.events).toEqual([
				`directory:${dirname(directory)}`,
				`directory:${parent}`,
				"append:main.jsonl",
				`directory:${directory}`,
			]);
			files.events.length = 0;
			const id = await storage.mintId<DocumentId>();
			await commitWrites(
				storage,
				[
					{
						type: "document.create",
						record: { id, kind: "notes", scope: { kind: "session" } },
						content: { kind: "base", version: 1, value: {} },
					},
				],
				context,
			);
			expect(files.events).toEqual([
				`append:doc-${id}.jsonl`,
				`file:doc-${id}.jsonl`,
				`directory:${directory}`,
				"append:main.jsonl",
			]);
			files.events.length = 0;
			await commitWrites(
				storage,
				[{ type: "document.change", id, content: { kind: "base", version: 1, value: { answer: 42 } } }],
				context,
			);
			expect(files.events).not.toContain(`directory:${directory}`);
			files.events.length = 0;
			await commitWrites(
				storage,
				[{ type: "document.change", id, content: { kind: "base", version: 1, value: { answer: 43 } } }],
				context,
			);
			expect(files.events.indexOf(`directory:${directory}`)).toBeLessThan(files.events.indexOf("append:main.jsonl"));
		} finally {
			await storage.close(context);
		}
	} finally {
		await rm(parent, { recursive: true, force: true });
	}
});

test("a directory flush failure writes no marker and poisons the writer", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-directory-refused-"));
	const files = new RecordedFiles({ cwd: directory });
	const storage = await JsonlStorage.open(directory, files, context, { fsync: true });
	try {
		const before = await readFile(join(directory, "main.jsonl"), "utf8");
		const id = await storage.mintId<DocumentId>();
		files.refuseDirectory = true;
		const receipts: number[] = [];
		await expect(
			storage.commit(
				[
					[
						{
							type: "document.create",
							record: { id, kind: "notes", scope: { kind: "session" } },
							content: { kind: "base", version: 1, value: {} },
						},
					],
				],
				(_index, seq) => receipts.push(seq),
				context,
			),
		).rejects.toBeInstanceOf(JsonlStoragePoisonedError);
		expect(receipts).toEqual([]);
		expect(await readFile(join(directory, "main.jsonl"), "utf8")).toBe(before);
		await expect(storage.document(id, "current", context)).rejects.toBeInstanceOf(JsonlStoragePoisonedError);
	} finally {
		await storage.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});
