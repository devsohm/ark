import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";

import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { decodeJsonl, encodeJsonl, readHostArchive, type ArchivePart } from "../src/store/index.ts";
import { openStore } from "@ark/core/store";
import { sqliteBackend } from "@ark/core/store/backend";
import { TABLES } from "../src/store/schema.ts";
import { createDocument } from "../src/store/engine.ts";
import { ObjectsStore } from "../src/store/store.ts";

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
	const values: T[] = [];
	for await (const value of source) values.push(value);
	return values;
}

const hostManifest = { kind: "manifest", format: 1, schema: 3, lastSeq: 3, nextId: 2, host: "room|left" };

const hostRecord = {
	id: 1,
	owner: "app",
	namespace: "state",
	kind: "counter",
	key: "room|left",
	host: "room|left",
	history: "none",
	createdAt: 1,
	revision: 1,
	version: 1,
	fingerprint: "counter-v1",
};

const created = { kind: "document.create", record: hostRecord };

const base = { kind: "document.revision", id: 1, seq: 1, content: { kind: "base", version: 1, value: { count: 1 } } };

const hostEnd = (writes: number) => ({ kind: "end", writes });

test.each([
	["write count mismatch", [hostManifest, hostEnd(1)], "counts 1 writes"],
	[
		"duplicate address",
		[hostManifest, created, base, { ...created, record: { ...hostRecord, id: 2 } }],
		"second record at one address",
	],
	["revision without record", [hostManifest, base], "revision follows its record"],
	["revision sequence regression", [hostManifest, created, base, base], "revision follows its record"],
	[
		"wrong delta version",
		[hostManifest, created, base, { ...base, seq: 2, content: { kind: "delta", version: 2, ops: [] } }],
		"delta without a base",
	],
	[
		"invalid delta",
		[
			hostManifest,
			created,
			base,
			{ ...base, seq: 2, content: { kind: "delta", version: 1, ops: [["d", ["absent", "child"]]] } },
		],
		"delta that does not apply",
	],
	["missing base", [hostManifest, created, hostEnd(1)], "no base at its version"],
] satisfies [string, unknown[], string][])(
	"host archive refuses %s before publication",
	async (_name, parts, message) => {
		await expect(readHostArchive(parts, context)).rejects.toMatchObject({
			code: "invalid",
			message: expect.stringContaining(message),
		});
		expect(await readHostArchive([hostManifest, created, base, hostEnd(2)], context)).toMatchObject({
			host: "room|left",
			documents: [{ value: { count: 1 } }],
		});
	},
);

test("JSONL streaming handles a large record, a final unterminated line, and malformed UTF-8 or JSON", async () => {
	const parts: ArchivePart[] = [
		{ kind: "manifest", format: 1, schema: 3, lastSeq: 0, nextId: 1 },
		{
			kind: "document.revision",
			id: 1,
			seq: 1,
			content: { kind: "base", version: 1, value: "x".repeat(65536) },
		},
		{ kind: "end", writes: 1 },
	];
	async function* input() {
		yield* parts;
	}
	const bytes = await collect(encodeJsonl(input()));
	expect(
		await collect(
			decodeJsonl(
				(async function* () {
					yield* bytes;
				})(),
			),
		),
	).toEqual(parts);
	for (const [bytes, message] of [
		[new Uint8Array([0xc3]), "not UTF-8"],
		[new TextEncoder().encode("{}\nnot-json"), "line 2 is not JSON"],
	] satisfies [Uint8Array, string][])
		await expect(
			collect(
				decodeJsonl(
					(async function* () {
						yield bytes;
					})(),
				),
			),
		).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining(message) });
	expect(
		await collect(
			decodeJsonl(
				(async function* () {
					yield new TextEncoder().encode(' \n{"kept":true}');
				})(),
			),
		),
	).toEqual([{ kept: true }]);
});

test("outbox validates cursors and refuses a persisted future format without damaging committed documents", async () => {
	const db = await openNodeSqliteDatabase(":memory:"),
		store = await openStore(sqliteBackend(db), context, { outbox: true });
	if (!(store instanceof ObjectsStore) || !store.outbox) throw new Error("Expected the SQLite outbox");
	try {
		for (const [after, limit] of [
			[0.5, 1],
			[0, 0],
			[0, 1.5],
		])
			await expect(store.outbox.read(after!, limit!, context)).rejects.toMatchObject({ code: "invalid" });
		await expect(store.outbox.trim(1, context)).rejects.toMatchObject({ code: "invalid" });
		await store.commit(
			[
				createDocument(
					{ owner: "app", namespace: "notes", kind: "note" },
					{
						version: 1,
						fingerprint: "note-v1",
						value: "saved",
					},
					'"saved"',
				),
			],
			{ admit: () => true, adopt() {} },
			context,
		);
		await db.run(`UPDATE ${TABLES.outbox} SET format = 99`);
		await expect(store.outbox.read(0, 1, context)).rejects.toMatchObject({
			code: "unavailable",
			message: expect.stringContaining("format 99"),
		});
		expect(await db.all(`SELECT content FROM ${TABLES.revisions}`)).toEqual([{ content: '"saved"' }]);
		await store.outbox.trim(1, context);
		expect(await store.outbox.read(1, 1, context)).toEqual([]);
	} finally {
		await store.close(context);
	}
});
