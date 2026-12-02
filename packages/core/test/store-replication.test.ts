import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { int, obj, opt, str } from "../src/contracts/index.ts";
import { applyBatch } from "../src/store/apply-batch.ts";
import type { ArchivePart } from "../src/store/archive.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { changeDocument, createDocument, loadDocument, readDocument, retireDocument } from "../src/store/engine.ts";
import { ColumnRef, inArray } from "../src/store/expression.ts";
import { importStore } from "../src/store/import.ts";
import { json } from "../src/store/json-column.ts";
import { decodeJsonl, encodeJsonl } from "../src/store/jsonl.ts";
import { query } from "../src/store/query.ts";
import type { StagedWrite } from "../src/store/step.ts";
import { openStore, type ObjectsStore } from "../src/store/store.ts";
import { defineTable } from "../src/store/table.ts";
import { TableChanges } from "../src/store/table-changes.ts";
import { evolveTable } from "../src/store/table-evolve.ts";
import { TableHandle } from "../src/store/table-handle.ts";
import { prepareTables } from "../src/store/table-migration.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";

const fence = { admit: () => true, adopt: () => {} };
const definition = defineTable("notes", {
	version: 1,
	columns: {
		id: str(),
		n: int(),
		extra: opt(json(obj({ text: str() }), { version: 1 })),
	},
	key: ["id"],
	indexes: { by_n: ["n"] },
});
const owner = {
	label: "app",
	scope: {},
	assertLive() {},
	fail(error: Error): void {
		throw error;
	},
};
async function collect<Value>(input: AsyncIterable<Value>): Promise<Value[]> {
	const values: Value[] = [];
	for await (const value of input) values.push(value);
	return values;
}
async function* from<Value>(values: readonly Value[]): AsyncIterable<Value> {
	yield* values;
}
async function fresh(): Promise<ObjectsStore> {
	return (await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context, {
		outbox: true,
	})) as ObjectsStore;
}

it.each([
	"nonfinite sequence",
	"nonfinite next ID",
	"skipped sequence",
	"backwards next ID",
	"future document ID",
] as const)("rejects a replicated commit with a %s and still accepts the correct commit", async (defect) => {
	const source = await fresh(),
		replica = await fresh();
	try {
		await source.commit(
			[
				createDocument(
					{ owner: "replication", namespace: "drafts", kind: "note" },
					{ version: 1, fingerprint: "v1", value: { n: 4 } },
					'{"n":4}',
				),
			],
			fence,
			context,
		);
		const [saved] = await source.outbox!.read(0, 10, context);
		if (!saved) throw new Error("The source did not record its commit");
		const invalid = {
			...saved,
			seq: defect === "nonfinite sequence" ? Number.NaN : defect === "skipped sequence" ? saved.seq + 1 : saved.seq,
			nextId:
				defect === "nonfinite next ID" ? Number.POSITIVE_INFINITY : defect === "backwards next ID" ? 1 : saved.nextId,
			writes: saved.writes.map((write) =>
				defect === "future document ID" && write.kind === "document.create"
					? { ...write, record: { ...write.record, id: saved.nextId } }
					: write,
			),
		};
		const before = await collect(replica.export(context));
		await expect(applyBatch(replica, [invalid], context)).rejects.toMatchObject({ code: "invalid", reason: "args" });
		expect(replica.lastSeq).toBe(0);
		expect(await collect(replica.export(context))).toEqual(before);
		await applyBatch(replica, [saved], context);
		expect(replica.lastSeq).toBe(saved.seq);
		expect(await collect(replica.export(context))).toEqual(await collect(source.export(context)));
	} finally {
		await source.close(context);
		await replica.close(context);
	}
});

it("accepts a replicated final safe integer ID and retains that exact ID in SQLite and the outbox", async () => {
	const source = await fresh(),
		replica = await fresh();
	try {
		await source.commit(
			[
				createDocument(
					{ owner: "replication", namespace: "drafts", kind: "note" },
					{ version: 1, fingerprint: "v1", value: { n: 9 } },
					'{"n":9}',
				),
			],
			fence,
			context,
		);
		const [saved] = await source.outbox!.read(0, 10, context);
		if (!saved) throw new Error("The source did not record its commit");
		const final = {
			...saved,
			nextId: Number.MAX_SAFE_INTEGER,
			writes: saved.writes.map((write) =>
				write.kind === "document.create"
					? { ...write, record: { ...write.record, id: Number.MAX_SAFE_INTEGER } }
					: write,
			),
		};
		await applyBatch(replica, [final], context);
		expect(replica.nextId).toBe(Number.MAX_SAFE_INTEGER);
		expect(await replica.read((db) => readDocument(db, Number.MAX_SAFE_INTEGER), context)).toMatchObject({
			id: Number.MAX_SAFE_INTEGER,
			revision: 1,
		});
		expect(await replica.outbox!.read(0, 10, context)).toEqual([final]);
	} finally {
		await source.close(context);
		await replica.close(context);
	}
});

it("replays document deltas, replacement bases and retirement from recorded commits", async () => {
	const source = await fresh(),
		replica = await fresh();
	let id = 0;
	const copy = async () => {
		await applyBatch(replica, await source.outbox!.read(replica.lastSeq, 10, context), context);
		return replica.read(async (db) => {
			const record = await readDocument(db, id);
			return record === undefined ? undefined : loadDocument(db, record);
		}, context);
	};
	try {
		await source.commit(
			[
				createDocument(
					{ owner: "replication", namespace: "drafts", kind: "note" },
					{ version: 1, fingerprint: "v1", value: { n: 0 } },
					'{"n":0}',
					(value) => {
						id = value;
					},
				),
			],
			fence,
			context,
		);
		expect(await copy()).toMatchObject({ value: { n: 0 }, version: 1, record: { revision: 1 } });
		await source.commit(
			[changeDocument(id, 1, { kind: "delta", version: 1, ops: [["s", ["n"], 7]] }, '[["s",["n"],7]]')],
			fence,
			context,
		);
		expect(await copy()).toMatchObject({ value: { n: 7 }, version: 1, record: { revision: 2 } });
		await source.commit(
			[
				changeDocument(
					id,
					2,
					{ kind: "base", version: 2, fingerprint: "v2", value: { text: "saved" } },
					'{"text":"saved"}',
				),
			],
			fence,
			context,
		);
		expect(await copy()).toMatchObject({
			value: { text: "saved" },
			version: 2,
			record: { revision: 3, fingerprint: "v2" },
		});
		await source.commit([retireDocument(id, 3)], fence, context);
		expect(await copy()).toBeUndefined();
		expect(replica.lastSeq).toBe(4);
		expect(await collect(replica.export(context))).toEqual(await collect(source.export(context)));
	} finally {
		await source.close(context);
		await replica.close(context);
	}
});

it("rejected table edits leave a replica ready to replay a rename and a dropped JSON column", async () => {
	const source = await fresh(),
		replica = await fresh();
	try {
		await prepareTables([{ table: "app:notes", definition }], source, fence, "app", context);
		const writes: StagedWrite[] = [];
		new TableChanges(new TableHandle(definition, "app:notes", source, owner), writes).put({
			id: "a",
			n: 7,
			extra: { text: "retained until dropped" },
		});
		await source.commit(writes, fence, context);
		await applyBatch(replica, await source.outbox!.read(0, 100, context), context);
		const before = await collect(replica.export(context));
		for (const write of [
			{ kind: "index", table: "app:absent", name: "by_id", columns: ["id"] },
			{
				kind: "alter",
				table: "app:notes",
				version: 2,
				edit: { kind: "json", name: "extra", column: { type: "str" } },
			},
		] as const) {
			const seq = replica.lastSeq;
			await expect(
				applyBatch(replica, [{ seq: seq + 1, nextId: replica.nextId, writes: [write] }], context),
			).rejects.toMatchObject({ code: "invalid", reason: "args" });
			expect(replica.lastSeq).toBe(seq);
			expect(await collect(replica.export(context))).toEqual(before);
		}
		const next = evolveTable(definition, (table) => table.rename("n", "score").drop("extra"));
		await prepareTables([{ table: "app:notes", definition: next }], source, fence, "app", context);
		const commits = await source.outbox!.read(replica.lastSeq, 100, context);
		expect(
			commits.flatMap((commit) => commit.writes).flatMap((write) => (write.kind === "alter" ? [write.edit.kind] : [])),
		).toEqual(["rename", "drop"]);
		await applyBatch(replica, commits, context);
		expect(await collect(replica.export(context))).toEqual(await collect(source.export(context)));
		expect(await new TableHandle(next, "app:notes", replica, owner).get({ id: "a" }, context)).toEqual({
			id: "a",
			score: 7,
		});
	} finally {
		await source.close(context);
		await replica.close(context);
	}
});

it.each(["missing", "wrong-revision"] as const)(
	"a %s document stops replication and rolls back earlier writes in that batch",
	async (mode) => {
		const source = await fresh(),
			replica = await fresh();
		let id = 0;
		try {
			await source.commit(
				[
					createDocument(
						{ owner: "replication", namespace: "drafts", kind: "note" },
						{ version: 1, fingerprint: "v1", value: { n: 0 } },
						'{"n":0}',
						(value) => {
							id = value;
						},
					),
				],
				fence,
				context,
			);
			await applyBatch(replica, await source.outbox!.read(0, 10, context), context);
			const before = await collect(replica.export(context));
			await source.commit(
				[changeDocument(id, 1, { kind: "delta", version: 1, ops: [["s", ["n"], 1]] }, '[["s",["n"],1]]')],
				fence,
				context,
			);
			const batch = (await source.outbox!.read(1, 10, context))[0];
			const change = batch?.writes[0];
			if (!batch || change?.kind !== "document.change") throw new Error("Document change was not recorded");
			await expect(
				applyBatch(
					replica,
					[{ ...batch, writes: [change, { ...change, ...(mode === "missing" ? { id: id + 10 } : { revision: 99 }) }] }],
					context,
				),
			).rejects.toThrow(/not live at revision/);
			expect(replica.lastSeq).toBe(1);
			expect(await collect(replica.export(context))).toEqual(before);
			await expect(applyBatch(replica, [], context)).rejects.toThrow(/diverged/);
		} finally {
			await source.close(context);
			await replica.close(context);
		}
	},
);

it("exports through split UTF-8 JSONL, imports, and replays the outbox into the same stored state", async () => {
	const source = await fresh(),
		replica = await fresh();
	let imported: ObjectsStore | undefined;
	try {
		await prepareTables([{ table: "app:notes", definition }], source, fence, "app", context);
		const handle = new TableHandle(definition, "app:notes", source, owner),
			writes: StagedWrite[] = [],
			changes = new TableChanges(handle, writes);
		changes.put({ id: "a", n: 1, extra: { text: "café 😀" } });
		changes.put({ id: "b", n: 2 });
		changes.update({ id: "b" }, { n: 8 });
		changes.delete({ id: "absent" });
		writes.push(
			createDocument(
				{ owner: "app", namespace: "notes", kind: "note" },
				{ version: 1, fingerprint: "one", value: { ready: true } },
				'{"ready":true}',
			),
		);
		await source.commit(writes, fence, context);
		const next = evolveTable(definition, (table) =>
			table.add("tag", str({ default: "" })).rows((row) => ({ tag: row.id })),
		);
		await prepareTables([{ table: "app:notes", definition: next }], source, fence, "app", context);
		const archive = await collect(source.export(context)),
			encoded = await collect(encodeJsonl(from(archive)));
		const bytes = encoded.flatMap((chunk) => Array.from(chunk, (byte) => Uint8Array.of(byte)));
		imported = (await importStore(
			sqliteBackend(await openNodeSqliteDatabase(":memory:")),
			decodeJsonl(from(bytes)),
			context,
		)) as ObjectsStore;
		expect(await collect(imported.export(context))).toEqual(archive);
		await applyBatch(replica, await source.outbox!.read(0, 100, context), context);
		expect(await collect(replica.export(context))).toEqual(archive);
		expect((await new TableHandle(next, "app:notes", imported, owner).page(query(next), 10, context)).items).toEqual([
			{ id: "a", n: 1, extra: { text: "café 😀" }, tag: "a" },
			{ id: "b", n: 8, tag: "b" },
		]);
	} finally {
		await source.close(context);
		await replica.close(context);
		await imported?.close(context);
	}
});
it("rolls back a malformed archive, including schema creation", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-import-")),
		file = join(directory, "import.sqlite");
	try {
		const parts: ArchivePart[] = [
			{ kind: "manifest", format: 1, schema: 2, lastSeq: 0, nextId: 2 },
			{ kind: "end", writes: 1 },
		];
		await expect(importStore(sqliteBackend(await openNodeSqliteDatabase(file)), parts, context)).rejects.toThrow(
			"counts 1 writes",
		);
		const db = await openNodeSqliteDatabase(file);
		try {
			expect(await db.all("SELECT name FROM sqlite_master")).toEqual([]);
		} finally {
			await db.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
it("rejects a divergent replay atomically and refuses later batches", async () => {
	const source = await fresh(),
		replica = await fresh();
	try {
		await prepareTables([{ table: "app:notes", definition }], source, fence, "app", context);
		const handle = new TableHandle(definition, "app:notes", source, owner),
			writes: StagedWrite[] = [],
			changes = new TableChanges(handle, writes);
		changes.put({ id: "a", n: 1 });
		changes.update({ id: "a" }, { n: 3 });
		await source.commit(writes, fence, context);
		const commits = structuredClone(await source.outbox!.read(0, 100, context));
		const wrong = commits.flatMap((commit) => commit.writes).find((write) => write.kind === "update");
		if (wrong?.kind !== "update") throw new Error("Missing update write");
		Object.assign(wrong, { count: 2 });
		await expect(applyBatch(replica, commits, context)).rejects.toThrow("changed 1 rows, recorded 2");
		expect(replica.lastSeq).toBe(0);
		await expect(applyBatch(replica, [], context)).rejects.toThrow("diverged");
	} finally {
		await source.close(context);
		await replica.close(context);
	}
});

it("migrates multiple chunks through messages when the Node yield function is unavailable", async () => {
	const source = await fresh();
	try {
		await prepareTables([{ table: "portable:notes", definition }], source, fence, "portable", context);
		const writes: StagedWrite[] = [],
			changes = new TableChanges(new TableHandle(definition, "portable:notes", source, owner), writes);
		for (let index = 0; index < 205; index++) changes.put({ id: String(index), n: index });
		await source.commit(writes, fence, context);
		const next = evolveTable(definition, (table) =>
			table.add("tag", str({ default: "" })).rows((row) => ({ tag: `row-${row.id}` })),
		);
		const immediate = Object.getOwnPropertyDescriptor(globalThis, "setImmediate");
		Object.defineProperty(globalThis, "setImmediate", { configurable: true, writable: true, value: undefined });
		try {
			await prepareTables([{ table: "portable:notes", definition: next }], source, fence, "portable", context);
		} finally {
			if (immediate) Object.defineProperty(globalThis, "setImmediate", immediate);
			else Reflect.deleteProperty(globalThis, "setImmediate");
		}
		const rows = await source.read(
			(db) =>
				db.all<{ total: number; migrated: number }>(
					`SELECT count(*) AS total, sum(CASE WHEN tag = 'row-' || id THEN 1 ELSE 0 END) AS migrated FROM "portable:notes"`,
				),
			context,
		);
		expect(rows).toEqual([{ total: 205, migrated: 205 }]);
		expect(source.table("portable:notes")).toMatchObject({ version: 2, state: "ready" });
	} finally {
		await source.close(context);
	}
});

it.each(["update", "updateWhere"] as const)(
	"replicated JSON %s without an explicit column tag uses the current column version",
	async (kind) => {
		const source = await fresh(),
			replica = await fresh();
		try {
			await prepareTables([{ table: "app:notes", definition }], source, fence, "app", context);
			const handle = new TableHandle(definition, "app:notes", source, owner),
				initial: StagedWrite[] = [];
			new TableChanges(handle, initial).put({ id: "a", n: 1, extra: { text: "before" } });
			await source.commit(initial, fence, context);
			const writes: StagedWrite[] = [],
				changes = new TableChanges(handle, writes);
			if (kind === "update") changes.update({ id: "a" }, { extra: { text: "after" } });
			else changes.updateWhere(inArray(new ColumnRef<string, "str">("id"), ["a"]), { extra: { text: "after" } });
			await source.commit(writes, fence, context);
			const commits = (await source.outbox!.read(0, 100, context)).map((commit) => ({
				...commit,
				writes: commit.writes.map((write) => (write.kind === kind ? { ...write, columns: {} } : write)),
			}));
			await applyBatch(replica, commits, context);
			expect(await new TableHandle(definition, "app:notes", replica, owner).get({ id: "a" }, context)).toEqual({
				id: "a",
				n: 1,
				extra: { text: "after" },
			});
			expect(replica.lastSeq).toBe(source.lastSeq);
		} finally {
			await source.close(context);
			await replica.close(context);
		}
	},
);
it("an in-array query retains the requested rows and their native key order", async () => {
	const store = await fresh();
	try {
		await prepareTables([{ table: "app:notes", definition }], store, fence, "app", context);
		const handle = new TableHandle(definition, "app:notes", store, owner),
			writes: StagedWrite[] = [],
			changes = new TableChanges(handle, writes);
		for (const id of ["a", "b", "c"]) changes.put({ id, n: 1 });
		await store.commit(writes, fence, context);
		expect(
			await handle.page(
				query(definition).where((row) => inArray(row.id, ["c", "a", "absent"])),
				10,
				context,
			),
		).toEqual({
			items: [
				{ id: "a", n: 1 },
				{ id: "c", n: 1 },
			],
		});
	} finally {
		await store.close(context);
	}
});
