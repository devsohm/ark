import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { hostKind, int, str } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { StoreOwnerTables } from "../src/store/adapter.ts";
import { createDocument } from "../src/store/engine.ts";
import {
	deleteHostData,
	exportHostData,
	hostDataOwners,
	importHostData,
	readHostArchive,
	tablesToMigrate,
} from "../src/store/host-data.ts";
import { openStore, sqliteBackend, defineTable, host, type ArchivePart } from "../src/store/index.ts";

const Room = hostKind("archive.room", { id: str() }),
	left = Room({ id: "left" }),
	right = Room({ id: "right" });
const Other = hostKind("archive.other");
const fence = { admit: () => true, adopt() {} };
const Rows = defineTable("rows", {
	version: 1,
	columns: { room: host(Room), id: str(), value: int() },
	key: ["room", "id"],
	indexes: { by_value: ["value"] },
});
async function collect(source: AsyncIterable<ArchivePart>) {
	const parts: ArchivePart[] = [];
	for await (const part of source) parts.push(part);
	return parts;
}
async function opened() {
	return openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
}

test("address archives round-trip rows, documents and indexes without an object runtime", async () => {
	const source = await opened(),
		target = await opened(),
		claimant = { label: "archive" };
	try {
		const owner = new StoreOwnerTables(source, "alpha", claimant),
			rows = owner.declare(Rows);
		owner.declare(defineTable("unscoped", { version: 1, columns: { id: str() }, key: ["id"] }));
		await owner.prepare(context);
		for (const address of [left, right])
			await source.commit(
				[
					{
						order: "write",
						async apply(step) {
							return [await rows.put(step, rows.encode({ room: address, id: "one", value: 7 }))];
						},
					},
					createDocument(
						{ owner: "alpha", namespace: "state", kind: "counter", key: address.key, host: address.key },
						{ version: 1, fingerprint: "counter", value: { count: 7 } },
						'{"count":7}',
					),
				],
				fence,
				context,
			);
		const parts = await collect(exportHostData(source, left, context)),
			archive = await readHostArchive(parts, context);
		expect(archive.documents.map((d) => d.value)).toEqual([{ count: 7 }]);
		expect(archive.tables[0]?.indexes).toHaveLength(1);
		expect(await hostDataOwners(source, left.key, undefined, context)).toEqual(new Set(["alpha"]));
		expect(await hostDataOwners(target, left.key, archive, context)).toEqual(new Set(["alpha"]));
		expect(tablesToMigrate(target, archive)).toEqual([]);
		expect(
			await importHostData(
				target,
				archive,
				{ target: right.key, existing: "refuse", histories: new Map() },
				{ fence, after: [] },
				context,
			),
		).toEqual({ documents: 1, rows: 1 });
		const restored = await readHostArchive(await collect(exportHostData(target, right, context)), context);
		expect(restored.documents.map((d) => d.value)).toEqual([{ count: 7 }]);
		expect(restored.tables[0]?.puts.map((p) => p.row)).toEqual([{ room: right.key, id: "one", value: 7 }]);
		expect(tablesToMigrate(target, restored)).toEqual([]);
		await expect(
			importHostData(
				target,
				restored,
				{ target: Other().key, existing: "replace", histories: new Map() },
				{ fence, after: [] },
				context,
			),
		).rejects.toThrow("another kind");
		await expect(
			importHostData(
				target,
				restored,
				{ target: right.key, existing: "refuse", histories: new Map() },
				{ fence, after: [] },
				context,
			),
		).rejects.toThrow("has data");
		expect(await deleteHostData(target, right.key, { fence, after: [] }, context, new Set(["other"]))).toEqual({
			documents: 0,
			rows: 0,
		});
		expect(await deleteHostData(target, right.key, { fence, after: [] }, context, new Set(["alpha"]))).toEqual({
			documents: 1,
			rows: 1,
		});
		expect(await deleteHostData(target, right.key, { fence, after: [] }, context)).toEqual({ documents: 0, rows: 0 });
		expect(
			await hostDataOwners(
				target,
				right.key,
				{
					...archive,
					documents: [{ ...archive.documents[0]!, record: { ...archive.documents[0]!.record, owner: "beta" } }],
				},
				context,
			),
		).toEqual(new Set(["alpha", "beta"]));
		expect(await readHostArchive(await collect(exportHostData(target, right, context)), context)).toMatchObject({
			documents: [],
			tables: [{ puts: [] }],
		});
	} finally {
		source.claims.release(claimant);
		await source.close(context);
		await target.close(context);
	}
});

const manifest = { kind: "manifest", format: 1, schema: 3, lastSeq: 1, nextId: 2, host: left.key };
const table = {
	kind: "table",
	table: "alpha:rows",
	version: 1,
	state: "ready",
	columns: Rows.record,
	key: Rows.key,
	fingerprint: Rows.fingerprint,
};
const put = { kind: "put", table: "alpha:rows", row: { room: left.key, id: "one", value: 1 }, version: 1, columns: {} };
const index = { kind: "index", table: "alpha:rows", name: "by_value", columns: ["value"] };
const record = {
	id: 1,
	owner: "alpha",
	namespace: "state",
	kind: "counter",
	host: left.key,
	key: left.key,
	history: "none",
	createdAt: 1,
	revision: 1,
	version: 1,
	fingerprint: "counter",
};
const created = { kind: "document.create", record };
const base = { kind: "document.revision", id: 1, seq: 1, content: { kind: "base", version: 1, value: { count: 1 } } };
const end = (writes: number) => ({ kind: "end", writes });

test.each([
	["missing manifest", [table]],
	["repeated manifest", [manifest, manifest]],
	["new format", [{ ...manifest, format: 2 }]],
	["new schema", [{ ...manifest, schema: 999 }]],
	["missing address", [{ ...manifest, host: undefined }]],
	["damaged address", [{ ...manifest, host: "bad\ud800" }]],
	["trailing entry", [manifest, end(0), end(0)]],
	["missing end", [manifest]],
	["repeated table", [manifest, table, table]],
	["unscoped table", [manifest, { ...table, columns: { id: { type: "str" } }, key: ["id"] }]],
	[
		"two address columns",
		[manifest, { ...table, columns: { ...Rows.record, other: { type: "str", host: Room.kind } } }],
	],
	["row before table", [manifest, put]],
	["row after index", [manifest, table, index, put]],
	["wrong row address", [manifest, table, { ...put, row: { ...put.row, room: right.key } }]],
	["index before table", [manifest, index]],
	["wrong record address", [manifest, { ...created, record: { ...record, host: right.key } }]],
	["historical record", [manifest, { ...created, record: { ...record, history: "rewindable" } }]],
	["retired record", [manifest, { ...created, record: { ...record, retiredAt: 2 } }]],
	["record metadata", [manifest, { ...created, record: { ...record, meta: "data" } }]],
	["malformed owner", [manifest, { ...created, record: { ...record, owner: "bad\ud800" } }]],
	["table after document", [manifest, created, base, table]],
] satisfies [string, unknown[]][])("address archive rejects %s without opening a host", async (_label, parts) => {
	await expect(readHostArchive(parts, context)).rejects.toThrow();
});

test("address archive replays document deltas before exposing the detached value", async () => {
	const archive = await readHostArchive(
		[
			manifest,
			created,
			base,
			{ kind: "document.revision", id: 1, seq: 2, content: { kind: "delta", version: 1, ops: [["s", ["count"], 2]] } },
			end(3),
		],
		context,
	);
	expect(archive.documents[0]?.value).toEqual({ count: 2 });
});

test("row-only address data refuses overwrite and incomplete table migrations remain identifiable", async () => {
	const { importStore } = await import("../src/store/import.ts");
	const rowsOnly = await readHostArchive([manifest, table, put, end(2)], context),
		target = await opened();
	try {
		const plan = { target: left.key, existing: "refuse", histories: new Map() } as const;
		await importHostData(target, rowsOnly, plan, { fence, after: [] }, context);
		await expect(importHostData(target, rowsOnly, plan, { fence, after: [] }, context)).rejects.toThrow("has data");
		expect(
			tablesToMigrate(target, {
				...rowsOnly,
				tables: rowsOnly.tables.map((t) => ({ ...t, write: { ...t.write, state: "migrating" } })),
			}),
		).toEqual([table.table]);
	} finally {
		await target.close(context);
	}
	for (const state of ["migrating", "ready"] as const) {
		const copy = await importStore(
			sqliteBackend(await openNodeSqliteDatabase(":memory:")),
			[{ kind: "manifest", format: 1, schema: 3, lastSeq: 1, nextId: 2 }, { ...table, version: 2, state }, end(1)],
			context,
		);
		try {
			expect(tablesToMigrate(copy, rowsOnly)).toEqual([table.table]);
			if (state === "migrating")
				await expect(
					importHostData(
						copy,
						rowsOnly,
						{ target: left.key, existing: "refuse", histories: new Map() },
						{ fence, after: [] },
						context,
					),
				).rejects.toThrow("migrating here");
		} finally {
			await copy.close(context);
		}
	}
});
