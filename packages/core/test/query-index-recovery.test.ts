import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { int, str } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { StoreOwnerTables, defineTable, openStore, sqliteBackend } from "../src/store/index.ts";
import { query } from "../src/store/query.ts";
import { eq } from "../src/store/expression.ts";
import { ReadPlan, type ShapeSlot } from "../src/store/read-plan.ts";
import { Read } from "../src/store/read.ts";
import { ReadIndex } from "../src/store/read-index.ts";
import { Step } from "../src/store/step.ts";
import { IdAllocator } from "../src/store/allocator.ts";
import { Reads } from "../src/store/reads.ts";
import { skips } from "../src/store/skip.ts";
import type { SqliteExecutor } from "../src/sqlite/index.ts";

test("indexed reads replace retained keys and preserve distinct changes while deleting candidates", async () => {
	const db = await openNodeSqliteDatabase(":memory:"),
		table = defineTable("rows", { version: 1, columns: { id: int(), n: int() }, key: ["id"] }),
		reads = new Reads();
	const plan = new ReadPlan(
			query(table).where((row) => eq(row.id, 1)),
			"rows",
			{},
			"rows",
			reads,
		),
		index = new ReadIndex(),
		read = new Read(plan, { kind: "rows", range: { limit: 1 } }, { adopt() {} }),
		step = new Step(db, 1, new IdAllocator(2), new Map());
	try {
		index.add(read);
		index.kept(read);
		read.know([{ id: 1, n: 1 }]);
		index.kept(read);
		read.know([{ id: 2, n: 1 }]);
		index.kept(read);
		const change = { table: "rows", kind: "put", key: { id: 1 }, assigned: undefined } as const,
			second = { ...change, kind: "update" } as const,
			deleted = { ...change, kind: "delete", key: { id: 2 } } as const;
		const into = new Map();
		await index.candidates("rows", [change, change, second, deleted], step, into);
		expect(into.get(read)).toEqual([change, second, deleted]);
		read.forget();
		index.kept(read);
		index.delete(read);
		index.delete(read);
		const count = new Read(new ReadPlan(query(table), "rows", {}, "count", reads), { kind: "count" }, { adopt() {} });
		index.add(count);
		index.kept(count);
		expect(await index.candidates("rows", [change], step, new Map())).toEqual(new Set([count]));
		index.delete(count);
		expect(await skips(read, [change], step, context)).toBe(false);
	} finally {
		await db.close();
	}
});

test("composite-key reads retain a boundary row for probes and tolerate an empty count adapter", async () => {
	const db = await openNodeSqliteDatabase(":memory:"),
		store = await openStore(sqliteBackend(db), context),
		claimant = { label: "read" };
	const definition = defineTable("rows", {
			version: 1,
			columns: { id: int(), n: int(), value: str() },
			key: ["id", "n"],
		}),
		owner = new StoreOwnerTables(store, "read", claimant),
		table = owner.declare(definition);
	try {
		await owner.prepare(context);
		await store.commit(
			[
				{
					order: "write",
					async apply(step) {
						return Promise.all([1, 2, 3].map((n) => table.put(step, table.encode({ id: 1, n, value: String(n) }))));
					},
				},
			],
			{ admit: () => true, adopt() {} },
			context,
		);
		const q = query(definition),
			plan = new ReadPlan(q, table.sql.table, {}, "rows", store.reads),
			read = new Read(plan, { kind: "rows", range: { limit: 1 } }, { adopt() {} });
		const run = await read.fetch(db, context);
		expect(run.kind).toBe("rows");
		if (run.kind === "rows") {
			expect(run.result.more).toBe(true);
			expect(run.result.rows).toHaveLength(1);
			expect(run.result.ids).toHaveLength(2);
			expect(read.probed(run.result.kept)).toMatchObject({ limit: 1, through: [1, 2] });
		}
		const slot: ShapeSlot = { last: undefined };
		const first = new ReadPlan(q, table.sql.table, {}, "rows", store.reads, slot),
			second = new ReadPlan(q, table.sql.table, {}, "rows", store.reads, slot);
		expect(second.order).toBe(first.order);
		const different = new ReadPlan(
			q.where((row) => eq(row.n, 2)),
			table.sql.table,
			{},
			"rows",
			store.reads,
			slot,
		);
		expect(different.select({ limit: 1 }).params).not.toEqual(first.select({ limit: 1 }).params);
		expect(first.probe({ limit: 1 }, ["id"], [1]).sql).toContain(" WHERE ");
		const counted = new Read(
			new ReadPlan(q, table.sql.table, {}, "count", store.reads),
			{ kind: "count" },
			{ adopt() {} },
		);
		const empty: Pick<SqliteExecutor, "get" | "all"> = {
			all: db.all.bind(db),
			async get<T>(): Promise<T | undefined> {
				return undefined;
			},
		};
		expect(await counted.fetch(empty, context)).toEqual({ kind: "count", count: 0 });
	} finally {
		store.claims.release(claimant);
		await store.close(context);
	}
});

test("a fixed prefix makes a later key column usable for an existence probe", async () => {
	const { defineColumns } = await import("../src/store/column-set.ts"),
		{ and, exists } = await import("../src/store/expression.ts");
	const columns = defineColumns("tenant.ids", {
		columns: { tenant: int(), id: int() },
		key: ["tenant", "id"],
		indexes: { by_id: ["id"] },
	});
	const partner = defineTable("partner", {
		version: 1,
		columns: columns.columns,
		key: ["tenant", "id"],
		indexes: { by_id: ["id"] },
		exposes: columns,
	});
	const root = defineTable("root", { version: 1, columns: { tenant: int(), id: int() }, key: ["tenant", "id"] }),
		bindings = new Reads();
	bindings.bind(columns.name, { table: "partner", definition: partner }, {});
	const q = query(root).where((row) =>
		and(
			eq(row.tenant, 2),
			exists(columns, { id: row.id }, () => eq(columns.refs.tenant, 2)),
		),
	);
	const plan = new ReadPlan(q, "root", {}, "rows", bindings);
	expect(plan.select({ limit: 1 }).params).toContain(2);
	expect(plan.uses.find((use) => use.role === "exists")?.keyed).toBe(true);
});

test("one joined read observes an atomic write to both its indexed and unindexed tables once", async () => {
	const { defineColumns } = await import("../src/store/column-set.ts"),
		{ OpenQuery } = await import("../src/store/open-query.ts"),
		{ Batch } = await import("../src/state/batch.ts"),
		{ TableHandle } = await import("../src/store/table-handle.ts"),
		{ TableChanges } = await import("../src/store/table-changes.ts"),
		{ ReadRefresh } = await import("../src/store/reads.ts");
	const db = await openNodeSqliteDatabase(":memory:"),
		store = await openStore(sqliteBackend(db), context),
		batch = new Batch(() => {}, undefined),
		owner = { label: "joined", scope: {}, assertLive() {}, fail() {} };
	const columns = defineColumns("joined.ids", { columns: { id: int(), n: int() }, key: ["id"] });
	const root = defineTable("root", { version: 1, columns: { id: int() }, key: ["id"] }),
		partner = defineTable("partner", { version: 1, columns: columns.columns, key: ["id"], exposes: columns }),
		tables = new StoreOwnerTables(store, "joined", owner);
	const roots = tables.declare(root),
		partners = tables.declare(partner),
		runs: unknown[] = [];
	await tables.prepare(context);
	store.reads.bind(columns.name, { table: partners.sql.table, definition: partner }, owner);
	store.reads.bind("second.binding", { table: partners.sql.table, definition: partner }, owner);
	store.reads.unbind("second.binding", owner);
	const opened = new OpenQuery(
			{ store, batch },
			{
				query: query(root)
					.join(columns, (row) => ({ id: row.id }))
					.where((row) => eq(row.id, 1)),
				table: roots.sql.table,
				projection: {},
				owner,
			},
			"rows",
			{ rebound() {} },
			context,
		),
		read = opened.read(
			{ kind: "rows", range: { limit: 1 } },
			{
				adopt(run) {
					runs.push(run);
				},
			},
		);
	try {
		await read.load();
		const staged: import("../src/store/step.ts").StagedWrite[] = [],
			a = new TableChanges(new TableHandle(root, roots.sql.table, store, owner), staged),
			b = new TableChanges(new TableHandle(partner, partners.sql.table, store, owner), staged);
		a.put({ id: 1 });
		b.put({ id: 1, n: 2 });
		const refresh = new ReadRefresh(
			store.reads,
			[roots.sql.table, partners.sql.table],
			() => [...a.changes(), ...b.changes()],
			context,
		);
		await store.commit(
			[...staged, refresh.write],
			{
				admit: () => true,
				adopt() {
					batch.within(() => refresh.adopt(), context);
				},
			},
			context,
		);
		expect(runs).toHaveLength(2);
		expect(runs.at(-1)).toMatchObject({ kind: "rows", result: { rows: [expect.objectContaining({ id: 1 })] } });
	} finally {
		opened.close();
		store.reads.unbind(columns.name, owner);
		store.claims.release(owner);
		await store.close(context);
	}
});
