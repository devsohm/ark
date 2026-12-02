import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { ROOT_CONVERSATION_ID, type EntryId, type StorageWrite } from "../src/index.ts";
import { JsonlCorruptionError } from "../src/storage/jsonl/index.ts";
import { openNodeJsonlStorage } from "../src/storage/jsonl/node.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

test.each(["main.jsonl", "doc-2.jsonl"] as const)(
	"invalid JSON on a complete %s line is reported without changing the journal",
	async (file) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-jsonl-syntax-"));
		const main = JSON.stringify({ format: 1, type: "commit", seq: 1, writes: [] }) + "\n";
		const sidecar =
			JSON.stringify({
				format: 1,
				type: "record",
				seq: 1,
				ordinal: 0,
				payload: { type: "document", id: 2, content: { kind: "base", version: 1, value: { count: 1 } } },
			}) + "\n";
		const text = (file === "main.jsonl" ? main : sidecar) + '{"invalid":]}\n';
		try {
			await writeFile(join(directory, "main.jsonl"), main);
			await writeFile(join(directory, file), text);
			for (const readOnly of [true, false]) {
				await expect(openNodeJsonlStorage(directory, context, { readOnly })).rejects.toMatchObject({
					name: "JsonlCorruptionError",
					message: `Malformed complete ${file} line 2`,
					cause: expect.any(SyntaxError),
				});
				expect(await readFile(join(directory, file), "utf8")).toBe(text);
			}
			await expect(openNodeJsonlStorage(directory, context)).rejects.toBeInstanceOf(JsonlCorruptionError);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);

test("a large SQLite entry batch survives chunking, pagination and reopening without missing rows", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-sqlite-batch-")),
		path = join(directory, "session.sqlite");
	let storage = await openNodeSqliteStorage(path);
	try {
		const ids = await Promise.all(Array.from({ length: 800 }, () => storage.mintId<EntryId>()));
		const writes: StorageWrite[] = [
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			...ids.map(
				(id, index): StorageWrite => ({
					type: "entry",
					value: {
						id,
						conversationId: ROOT_CONVERSATION_ID,
						kind: "note",
						data: { index, text: "body-" + index + ":" + "x".repeat(900) },
					},
				}),
			),
		];
		const seq = await commitWrites(storage, writes, context);
		await storage.close(context);
		storage = await openNodeSqliteStorage(path);
		const seen: EntryId[] = [];
		let page = await storage.scanEntries(
			{ conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
			91,
			undefined,
			context,
		);
		for (;;) {
			for (const entry of page.items) {
				const index = seen.length;
				expect(entry.data).toEqual({ index, text: "body-" + index + ":" + "x".repeat(900) });
				seen.push(entry.id);
			}
			if (page.next === undefined) break;
			page = await storage.scanEntries(
				{ conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
				91,
				page.next,
				context,
			);
		}
		expect(seen).toEqual(ids);
		for (const id of [ids[0], ids[400], ids[799]]) {
			if (id === undefined) throw new Error("Expected a minted entry ID");
			expect((await storage.entry(id, context))?.commitSeq).toBe(seq);
		}
	} finally {
		await storage.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});
