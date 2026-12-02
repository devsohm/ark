import { afterEach, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bool, hostKind, int, local, obj, opt, str } from "../src/contracts/index.ts";
import { StoreOwnerTables } from "../src/store/adapter.ts";
import { exportHostData, type HostImportOptions } from "../src/store/host-data.ts";
import type { Context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { importHostData, readHostArchive } from "../src/store/host-data.ts";
import {
	defineTable,
	eq,
	evolveTable,
	host,
	json,
	openStore,
	sqliteBackend,
	type ArchivePart,
	type TableDefinition,
} from "../src/store/index.ts";

const Room = hostKind("room", { id: str() }),
	address = Room({ id: "a" });
const First = defineTable("rows", {
	version: 1,
	columns: {
		room: host(Room),
		id: str(),
		n: int(),
		enabled: bool({ default: true }),
		gone: opt(str()),
		meta: opt(json(obj({ n: int() }), { version: 1 })),
	},
	key: ["room", "id"],
});
const Second = evolveTable(First, (table) =>
	table
		.rename("n", "score")
		.json(
			"meta",
			json(obj({ n: int(), tag: str() }), {
				version: 2,
				migrate: (old) => ({ ...(old as { n: number }), tag: "old" }),
			}),
		)
		.add("label", str({ default: "none" }))
		.rows((row) => ({
			score: row.score * 3,
			...(row.id === "touched" ? { meta: { n: row.meta!.n, tag: "new" } } : {}),
		}))
		.drop("gone")
		.index("score", ["score"]),
);
const Third = evolveTable(Second, (table) =>
	table.update({ where: (row) => eq(row.id, "touched"), set: { enabled: false, label: "marked" } }).dropIndex("score"),
);
const Owner = local("test.import-history", { version: 1, params: {}, members: {} });
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});
async function target(definition: TableDefinition = Third, extraTable = false) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	cleanup.push(() => store.close(context));
	const claimant = { label: "archive-test" };
	const tables = new StoreOwnerTables(store, Owner.name, claimant);
	tables.declare(definition);
	if (extraTable) tables.declare(defineTable("metadata", { version: 1, columns: { id: int() }, key: ["id"] }));
	await tables.prepare(context);
	cleanup.push(async () => {
		store.claims.release(claimant);
	});
	const storage = {
		exportHostData: (address: Parameters<typeof exportHostData>[1], ctx: Context) =>
			exportHostData(store, address, ctx),
		async importHostData(parts: Iterable<unknown>, ctx: Context, options: HostImportOptions = {}) {
			const archive = await readHostArchive(parts, ctx);
			return importHostData(
				store,
				archive,
				{
					target: options.address?.key ?? archive.host,
					existing: options.existing ?? "refuse",
					histories: new Map([[`${Owner.name}:rows`, definition]]),
				},
				{ after: [], fence: { admit: () => true, adopt() {} } },
				ctx,
			);
		},
	};
	return { storage, store };
}

function archive(
	definition: TableDefinition,
	rows: readonly Record<string, unknown>[],
	options: {
		migrating?: boolean;
		layout?: TableDefinition;
		versions?: readonly number[];
		cells?: readonly number[];
	} = {},
): unknown[] {
	const name = `${Owner.name}:rows`,
		layout = options.layout ?? definition;
	const parts: unknown[] = [
		{
			kind: "table",
			table: name,
			version: definition.version,
			state: options.migrating ? "migrating" : "ready",
			columns: layout.record,
			key: layout.key,
			fingerprint: definition.fingerprint,
		},
	];
	for (const [index, row] of rows.entries())
		parts.push({
			kind: "put",
			table: name,
			row: { room: address.key, ...row },
			version: options.versions?.[index] ?? 1,
			columns: row.meta === undefined ? {} : { meta: options.cells?.[index] ?? 1 },
		});
	return [
		{ kind: "manifest", format: 1, schema: 3, lastSeq: 1, nextId: 2, host: address.key },
		...parts,
		{ kind: "end", writes: parts.length },
	];
}
async function exported(
	app: Awaited<ReturnType<typeof target>>["storage"],
): Promise<Extract<ArchivePart, { kind: "put" }>[]> {
	const rows: Extract<ArchivePart, { kind: "put" }>[] = [];
	for await (const part of app.exportHostData(address, context)) if (part.kind === "put") rows.push(part);
	return rows;
}

it("a missing JSON cell version cannot partially replace the owner's existing rows", async () => {
	const t = await target();
	await t.storage.importHostData(archive(First, [{ id: "kept", n: 3, enabled: true }]), context);
	const before = await exported(t.storage),
		sequence = t.store.lastSeq,
		malformed = archive(First, [{ id: "bad", n: 1, enabled: true, meta: { n: 1 } }]);
	for (const part of malformed)
		if (typeof part === "object" && part !== null && Reflect.get(part, "kind") === "put")
			Reflect.set(part, "columns", {});
	await expect(t.storage.importHostData(malformed, context, { existing: "replace" })).rejects.toThrow(
		"no readable version",
	);
	expect(t.store.lastSeq).toBe(sequence);
	expect(await exported(t.storage)).toEqual(before);
	await t.storage.importHostData(archive(First, [{ id: "repaired", n: 1, enabled: true, meta: { n: 1 } }]), context, {
		existing: "replace",
	});
	expect((await exported(t.storage)).map(({ row }) => row.id)).toEqual(["repaired"]);
});

it.each([false, true])(
	"preserves row and JSON cell versions through ordered migrations, extra table=%s",
	async (extraTable) => {
		const t = await target(Third, extraTable);
		await t.storage.importHostData(
			archive(First, [
				{ id: "absent", n: 2, enabled: false },
				{ id: "touched", n: 1, enabled: true, gone: "remove", meta: { n: 1 } },
				{ id: "untouched", n: 4, enabled: true, meta: { n: 4 } },
			]),
			context,
		);
		expect((await exported(t.storage)).map(({ row, version, columns }) => ({ row, version, columns }))).toEqual([
			{ row: { room: address.key, id: "absent", score: 6, enabled: false, label: "none" }, version: 2, columns: {} },
			{
				row: {
					room: address.key,
					id: "touched",
					score: 3,
					enabled: false,
					label: "marked",
					meta: { n: 1, tag: "new" },
				},
				version: 3,
				columns: { meta: 2 },
			},
			{
				row: { room: address.key, id: "untouched", score: 12, enabled: true, label: "none", meta: { n: 4 } },
				version: 2,
				columns: { meta: 1 },
			},
		]);
	},
);

it("resumes unfinished migration steps while leaving already stamped rows unchanged", async () => {
	const t = await target();
	await t.storage.importHostData(
		archive(
			Second,
			[
				{ id: "pending", score: 2, enabled: true, label: "none" },
				{ id: "finished", score: 9, enabled: false, label: "none" },
			],
			{ migrating: true, layout: Second.evolution!.migration.step!.table, versions: [1, 2] },
		),
		context,
	);
	expect((await exported(t.storage)).map(({ row, version }) => [row.id, row.score, version])).toEqual([
		["finished", 9, 2],
		["pending", 6, 2],
	]);
	const seq = t.store.lastSeq;
	await expect(
		t.storage.importHostData(archive(First, [], { migrating: true }), context, { existing: "replace" }),
	).rejects.toThrow("no data step to resume");
	expect(t.store.lastSeq).toBe(seq);
});

it("refuses an imported table newer than its owner without changing existing data", async () => {
	const t = await target(First);
	const before = t.store.lastSeq;
	await expect(t.storage.importHostData(archive(Third, []), context)).rejects.toThrow("newer than 1 here");
	expect(t.store.lastSeq).toBe(before);
	expect(await exported(t.storage)).toEqual([]);
});

it("an older archive requires a migration history in its import plan and leaves persisted rows unchanged", async () => {
	const t = await target(Second);
	await t.storage.importHostData(archive(First, [{ id: "kept", n: 3, enabled: true }]), context);
	const before = await exported(t.storage);
	const seq = t.store.lastSeq;
	await expect(
		importHostData(
			t.store,
			await readHostArchive(archive(First, [{ id: "rejected", n: 4, enabled: false }]), context),
			{ target: address.key, existing: "replace", histories: new Map() },
			{ after: [], fence: { admit: () => true, adopt() {} } },
			context,
		),
	).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("its owner is not live") });
	expect(t.store.lastSeq).toBe(seq);
	expect(await exported(t.storage)).toEqual(before);
});

it.each(["missing host column", "renamed host column"] as const)(
	"refuses an archive whose recorded table has a %s without committing its rows",
	async (mode) => {
		const definition =
			mode === "missing host column"
				? defineTable("rows", {
						version: 1,
						columns: { room: str(), id: str(), n: int() },
						key: ["room", "id"],
					})
				: defineTable("rows", {
						version: 1,
						columns: { place: host(Room), id: str(), n: int() },
						key: ["place", "id"],
					});
		const t = await target(definition);
		{
			const seq = t.store.lastSeq;
			await expect(
				t.storage.importHostData(archive(First, [{ id: "rejected", n: 4, enabled: true }]), context),
			).rejects.toThrow(mode === "missing host column" ? "no host column of room here" : "a row that does not belong");
			expect(t.store.lastSeq).toBe(seq);
			expect(await exported(t.storage)).toEqual([]);
		}
	},
);

it("refuses an imported key already owned by another address without deleting that owner's row", async () => {
	const definition = defineTable("rows", {
		version: 1,
		columns: { room: host(Room), id: str(), n: int(), enabled: bool() },
		key: ["id"],
	});
	const t = await target(definition);
	const other = Room({ id: "other" });
	const saved = archive(First, [{ id: "shared-key", n: 7, enabled: true }]);
	await t.storage.importHostData(saved, context, { address: other });
	const seq = t.store.lastSeq;
	await expect(t.storage.importHostData(saved, context)).rejects.toThrow("exists (of another address)");
	expect(t.store.lastSeq).toBe(seq);
	expect(await exported(t.storage)).toEqual([]);
	const retained = [];
	for await (const part of t.storage.exportHostData(other, context)) if (part.kind === "put") retained.push(part.row);
	expect(retained).toEqual([{ room: other.key, id: "shared-key", n: 7, enabled: true }]);
});

it("refuses an archive older than the declared history and can import a supported version afterward", async () => {
	const current = defineTable("rows", {
		version: 2,
		columns: { room: host(Room), id: str(), n: int(), enabled: bool() },
		key: ["room", "id"],
	});
	const t = await target(current);
	const before = t.store.lastSeq;
	await expect(
		t.storage.importHostData(archive(First, [{ id: "old", n: 2, enabled: true }]), context),
	).rejects.toMatchObject({
		code: "invalid",
		reason: "args",
		message: expect.stringContaining("not in its owner's history"),
	});
	expect(t.store.lastSeq).toBe(before);
	expect(await exported(t.storage)).toEqual([]);
	expect(
		await t.storage.importHostData(
			archive(current, [{ id: "current", n: 3, enabled: false }], { versions: [2] }),
			context,
		),
	).toEqual({ documents: 0, rows: 1 });
	expect((await exported(t.storage)).map((part) => part.row)).toEqual([
		{ room: address.key, id: "current", n: 3, enabled: false },
	]);
});

it("import migration clears an optional JSON value and preserves absent renamed and added fields", async () => {
	const current = evolveTable(First, (table) =>
		table
			.rename("gone", "moved")
			.add("extra", opt(str()))
			.update({ set: { meta: undefined } }),
	);
	const t = await target(current);
	expect(
		await t.storage.importHostData(
			archive(First, [
				{ id: "set", n: 1, enabled: true, gone: "saved", meta: { n: 4 } },
				{ id: "absent", n: 2, enabled: false },
			]),
			context,
		),
	).toEqual({ documents: 0, rows: 2 });
	expect((await exported(t.storage)).map(({ row, version, columns }) => ({ row, version, columns }))).toEqual([
		{ row: { room: address.key, id: "absent", n: 2, enabled: false }, version: 2, columns: {} },
		{ row: { room: address.key, id: "set", n: 1, enabled: true, moved: "saved" }, version: 2, columns: {} },
	]);
});

it("column-only JSON renames carry cell versions without a row migration step", async () => {
	const renamed = evolveTable(First, (table) => table.rename("meta", "data"));
	const t = await target(renamed);
	await t.storage.importHostData(archive(First, [{ id: "one", n: 1, enabled: true, meta: { n: 7 } }]), context);
	expect((await exported(t.storage)).map(({ row, columns }) => ({ row, columns }))).toEqual([
		{ row: { room: address.key, id: "one", n: 1, enabled: true, data: { n: 7 } }, columns: { data: 1 } },
	]);
});
