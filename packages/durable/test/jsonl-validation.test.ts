import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, it } from "vitest";
import { JsonlCorruptionError } from "../src/storage/jsonl/index.ts";
import { openNodeJsonlStorage } from "../src/storage/jsonl/node.ts";

async function rejectCompleteRecord(file: "main.jsonl" | "doc-2.jsonl", value: unknown): Promise<void> {
	const directory = await mkdtemp(join(tmpdir(), "ark-journal-validation-"));
	const text = `${JSON.stringify(value)}\n`;
	const path = join(directory, file);
	try {
		await writeFile(path, text);
		await expect(openNodeJsonlStorage(directory, context), text).rejects.toBeInstanceOf(JsonlCorruptionError);
		expect(await readFile(path, "utf8"), text).toBe(text);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

it("rejects malformed complete commit records without repairing their bytes", async () => {
	const marker = { format: 1, type: "commit", seq: 1, writes: [] };
	for (const value of [
		null,
		[],
		3,
		{},
		{ ...marker, format: 2 },
		{ ...marker, type: "entry" },
		{ ...marker, seq: 0 },
		{ ...marker, seq: 1.25 },
		{ ...marker, seq: Number.MAX_SAFE_INTEGER + 1 },
		{ ...marker, writes: null },
	]) {
		await rejectCompleteRecord("main.jsonl", value);
	}
	for (const write of [
		null,
		[],
		{},
		{ type: "unknown" },
		{ type: "conversation", value: { id: "2" } },
		{ type: "entry", value: {} },
		{ type: "submission", value: null },
		{ type: "task", value: { id: 2, state: { status: "pending" } } },
		{ type: "task", value: { id: 2, state: null } },
		{ type: "document.retire", id: null },
		{ type: "task.sidecar", id: 2, ordinal: -1 },
		{ type: "document.change", id: "2", ordinal: 0 },
		{ type: "document.create", record: { id: "2" }, ordinal: 0 },
		{ type: "document.create", record: { id: 2 }, ordinal: 0.5 },
	]) {
		await rejectCompleteRecord("main.jsonl", { ...marker, writes: [write] });
	}
});

it("rejects malformed complete sidecar records before reclaiming unconfirmed data", async () => {
	const base = { kind: "base", version: 1, value: {} };
	const payload = { type: "document", id: 2, content: base };
	const record = { format: 1, type: "record", seq: 1, ordinal: 0, payload };
	for (const value of [
		null,
		[],
		{},
		{ ...record, format: 2 },
		{ ...record, type: "commit" },
		{ ...record, seq: 0 },
		{ ...record, ordinal: -1 },
		{ ...record, payload: null },
	]) {
		await rejectCompleteRecord("doc-2.jsonl", value);
	}
	for (const invalid of [
		{},
		{ type: "unknown" },
		{ type: "task", value: null },
		{ type: "task", value: { id: "2", state: { status: "pending" } } },
		{ type: "task", value: { id: 2 } },
		{ type: "task", value: { id: 2, state: { status: "terminal" } } },
		{ ...payload, id: "2" },
		{ ...payload, content: null },
		{ ...payload, content: { ...base, version: 0 } },
		{ ...payload, content: { ...base, version: 1.5 } },
		{ ...payload, content: { ...base, kind: "unknown" } },
		{ ...payload, content: { ...base, value: null } },
		{ ...payload, content: { ...base, value: [] } },
		{ ...payload, content: { kind: "delta", version: 1, ops: {} } },
	]) {
		await rejectCompleteRecord("doc-2.jsonl", { ...record, payload: invalid });
	}
});
