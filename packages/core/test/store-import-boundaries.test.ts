import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../src/context/index.ts";
import { importStore, sqliteBackend, type ArchivePart } from "../src/store/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";

const manifest = { kind: "manifest", format: 1, schema: 2, lastSeq: 5, nextId: 4 } as const;
const record = {
	id: 1,
	owner: "app",
	namespace: "notes",
	kind: "note",
	history: "rewindable",
	createdAt: 1,
	revision: 1,
	version: 1,
	fingerprint: "note-v1",
} as const;
const created = { kind: "document.create", record } as const;
const base = {
	kind: "document.revision",
	id: 1,
	seq: 1,
	content: { kind: "base", version: 1, value: { text: "saved" } },
} as const;
const table = {
	kind: "table",
	table: "app:notes",
	version: 1,
	state: "ready",
	columns: { id: { type: "str" } },
	key: ["id"],
	fingerprint: "notes-v1",
} as const;
const end = (writes: number) => ({ kind: "end", writes });

test("import refuses an existing store without changing its saved documents", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-import-existing-")),
		file = join(directory, "store.sqlite");
	const parts: ArchivePart[] = [manifest, created, base, { kind: "end", writes: 2 }];
	const store = await importStore(sqliteBackend(await openNodeSqliteDatabase(file)), parts, context);
	try {
		await expect(
			importStore(sqliteBackend(await openNodeSqliteDatabase(file)), [manifest, end(0)], context),
		).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("holds a store already") });
		const saved: ArchivePart[] = [];
		for await (const part of store.export(context)) saved.push(part);
		expect(saved).toEqual([{ ...manifest, schema: 3 }, ...parts.slice(1)]);
	} finally {
		await store.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test("an archive retains a host-tagged document at the final supported ID", async () => {
	const id = Number.MAX_SAFE_INTEGER;
	const parts: ArchivePart[] = [
		{ ...manifest, nextId: id },
		{ ...created, record: { ...record, id, host: "worker|final" } },
		{ ...base, id },
		{ kind: "end", writes: 2 },
	];
	const store = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), parts, context);
	try {
		const saved: ArchivePart[] = [];
		for await (const part of store.export(context)) saved.push(part);
		expect(saved).toEqual([{ ...manifest, nextId: id, schema: 3 }, ...parts.slice(1)]);
	} finally {
		await store.close(context);
	}
});

const malformed: [string, unknown[], string][] = [
	["missing manifest", [created], "manifest comes first"],
	["repeated manifest", [manifest, manifest], "manifest comes first"],
	["new archive format", [{ ...manifest, format: 2 }], "format 2 is not"],
	["new store schema", [{ ...manifest, schema: 1000 }], "newer than"],
	["host archive", [{ ...manifest, host: "host-address" }], "importHostData"],
	["missing end", [manifest], "no end part"],
	["trailing part", [manifest, end(0), end(0)], "after the end"],
	["repeated table", [manifest, table, table], "occurs twice"],
	["table after documents", [manifest, created, base, table], "tables come before"],
	[
		"row before table",
		[manifest, { kind: "put", table: table.table, row: { id: "a" }, version: 1, columns: {} }],
		"a put follows",
	],
	[
		"index before table",
		[manifest, { kind: "index", table: table.table, name: "by_id", columns: ["id"] }],
		"an index follows",
	],
	["duplicate document ID", [manifest, created, base, created], "id 1 occurs twice"],
	[
		"overlapping document lifetimes",
		[manifest, created, base, { ...created, record: { ...record, id: 2 } }],
		"overlapping lifetime",
	],
	["revision before its document", [manifest, base], "a revision follows"],
	[
		"namespace NUL before a malformed owner",
		[manifest, { ...created, record: { ...record, namespace: "bad\0", owner: "bad\ud800" } }],
		"text may not contain NUL",
	],
	[
		"malformed namespace before an owner NUL",
		[manifest, { ...created, record: { ...record, namespace: "bad\ud800", owner: "bad\0" } }],
		"an address is not well-formed text",
	],
	["revision from another document", [manifest, created, { ...base, id: 2 }], "a revision follows"],
	["revision beyond history", [manifest, created, { ...base, seq: 6 }], "outside its lifetime"],
	["repeated revision sequence", [manifest, created, base, base], "out of seq order"],
	[
		"delta without a base",
		[manifest, created, { ...base, content: { kind: "delta", version: 1, ops: [] } }],
		"delta without a base",
	],
	[
		"delta changes schema version",
		[manifest, created, base, { ...base, seq: 2, content: { kind: "delta", version: 2, ops: [] } }],
		"delta without a base",
	],
	["record without a base", [manifest, created, end(1)], "no base at its version"],
	[
		"base has an older version",
		[manifest, { ...created, record: { ...record, version: 2 } }, base, end(2)],
		"no base at its version",
	],
	[
		"retired latest record has a revision",
		[manifest, { ...created, record: { ...record, history: "latest", retiredAt: 2 } }, base],
		"keeps no revisions",
	],
	...(
		[
			["ID beyond allocator", { id: 4 }, "not below"],
			["creation beyond history", { createdAt: 6 }, "lifetime outside"],
			["retirement before creation", { createdAt: 3, retiredAt: 2 }, "lifetime outside"],
			["retirement beyond history", { retiredAt: 6 }, "lifetime outside"],
			["malformed owner", { owner: "bad\ud800" }, "not well-formed text"],
			["malformed metadata", { meta: "bad\ud800" }, "meta is not well-formed text"],
		] satisfies [string, object, string][]
	).map(([label, change, message]): [string, unknown[], string] => [
		label,
		[manifest, { ...created, record: { ...record, ...change } }],
		message,
	]),
];

test.each(malformed)("import rejects %s and rolls back schema creation", async (_label, parts, message) => {
	const directory = await mkdtemp(join(tmpdir(), "ark-import-boundary-"));
	const file = join(directory, "store.sqlite");
	try {
		await expect(importStore(sqliteBackend(await openNodeSqliteDatabase(file)), parts, context)).rejects.toMatchObject({
			code: "invalid",
			message: expect.stringContaining(message),
		});
		const reopened = await openNodeSqliteDatabase(file);
		try {
			expect(await reopened.all("SELECT name FROM sqlite_master")).toEqual([]);
		} finally {
			await reopened.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("nonoverlapping document incarnations and retired latest documents survive archive round trips", async () => {
	const parts: ArchivePart[] = [
		manifest,
		{ ...created, record: { ...record, retiredAt: 2 } },
		base,
		{ ...created, record: { ...record, id: 2, createdAt: 2 } },
		{ ...base, id: 2, seq: 2 },
		{ ...created, record: { ...record, id: 3, key: "retired", history: "latest", retiredAt: 2 } },
		{ kind: "end", writes: 5 },
	];
	const store = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), parts, context);
	try {
		const output: ArchivePart[] = [];
		for await (const part of store.export(context)) output.push(part);
		expect(output).toEqual([{ ...manifest, schema: 3 }, ...parts.slice(1)]);
	} finally {
		await store.close(context);
	}
});

test("archive paging preserves composite row keys, every document and a history spanning multiple pages", async () => {
	const parts: ArchivePart[] = [
		{ ...manifest, lastSeq: 105, nextId: 104 },
		{ ...table, columns: { ...table.columns, group: { type: "str" } }, key: ["group", "id"] },
	];
	for (let index = 0; index < 205; index++) {
		parts.push({
			kind: "put",
			table: table.table,
			version: 1,
			columns: {},
			row: { group: index < 103 ? "first" : "second", id: "row-" + String(index).padStart(3, "0") },
		});
	}
	for (let id = 1; id <= 103; id++) {
		parts.push({ ...created, record: { ...record, id, key: "document-" + id, revision: id === 1 ? 105 : 1 } });
		for (let seq = 1; seq <= (id === 1 ? 105 : 1); seq++) {
			parts.push({
				kind: "document.revision",
				id,
				seq,
				content:
					seq === 1
						? { kind: "base", version: 1, value: { count: 1 } }
						: { kind: "delta", version: 1, ops: [["s", ["count"], seq]] },
			});
		}
	}
	parts.push({ kind: "end", writes: parts.length - 1 });
	const store = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), parts, context);
	try {
		const exported: ArchivePart[] = [];
		const iterator = store.export(context);
		for await (const part of iterator) exported.push(part);
		expect(exported).toEqual([{ ...parts[0], schema: 3 }, ...parts.slice(1)]);
		expect(await iterator.next()).toEqual({ done: true, value: undefined });
		const restored = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), exported, context);
		try {
			const copied: ArchivePart[] = [];
			for await (const part of restored.export(context)) copied.push(part);
			expect(copied).toEqual(exported);
		} finally {
			await restored.close(context);
		}
	} finally {
		await store.close(context);
	}
});

test.each(["source failure", "cancellation"] as const)(
	"an interrupted import releases its input and preserves the original failure: %s",
	async (mode) => {
		const cancellation = withCancel(context);
		const entered = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		const failure = new Error("Archive download interrupted");
		let position = 0,
			returns = 0;
		const input: AsyncIterable<unknown> = {
			[Symbol.asyncIterator]() {
				return {
					async next() {
						if (position++ === 0) return { done: false, value: manifest };
						entered.resolve();
						await release.promise;
						throw failure;
					},
					async return() {
						returns++;
						release.resolve();
						throw new Error("Input cleanup also failed");
					},
				};
			},
		};
		const pending = importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), input, cancellation.context);
		try {
			await entered.promise;
			if (mode === "cancellation") {
				cancellation.cancel(failure);
				await expect(pending).rejects.toMatchObject({ code: "aborted", cause: failure });
			} else {
				release.resolve();
				await expect(pending).rejects.toBe(failure);
			}
			expect(returns).toBe(1);
		} finally {
			release.resolve();
			await pending.catch(() => {});
		}
	},
);
