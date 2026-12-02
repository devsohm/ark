import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bool, hostKind, int, str } from "../src/contracts/index.ts";
import type { JsonValue } from "../src/json.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { Batch, FramedSource } from "../src/state/internal.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { defineColumns } from "../src/store/column-set.ts";
import { and, eq, exists, not, or, prefix } from "../src/store/expression.ts";
import { OpenQuery } from "../src/store/open-query.ts";
import { LiveQuery } from "../src/store/live-query.ts";
import { query, type Query } from "../src/store/query.ts";
import { Read, type ReadExecutor, type ReadKind, type ReadRun } from "../src/store/read.ts";
import { ReadPlan } from "../src/store/read-plan.ts";
import { ReadRefresh, Reads } from "../src/store/reads.ts";
import { host as hostColumn } from "../src/store/host-column.ts";
import type { StagedWrite } from "../src/store/step.ts";
import { ObjectsStore, openStore } from "../src/store/store.ts";
import { defineTable } from "../src/store/table.ts";
import { TableChanges } from "../src/store/table-changes.ts";
import { TableHandle } from "../src/store/table-handle.ts";
import { prepareTables } from "../src/store/table-migration.ts";
import type { WatchCall } from "../src/watch.ts";

const groups = defineColumns("reading.groups", { columns: { id: str(), active: bool() }, key: ["id"] });

const groupTable = defineTable("groups", { version: 1, columns: groups.columns, key: ["id"], exposes: groups });

const rowsTable = defineTable("rows", { version: 1, columns: { id: int(), group: str(), note: str() }, key: ["id"] });

const fence = { admit: () => true, adopt() {} };

it("host-kind invalidation includes joined and existence-filtered reads and excludes unrelated reads", () => {
	const Room = hostKind("query-room", { id: str() });
	const exposed = defineColumns("rooms", {
		columns: { id: str(), room: hostColumn(Room) },
		key: ["id"],
	});
	const rooms = defineTable("rooms", { version: 1, columns: exposed.columns, key: ["id"], exposes: exposed });
	const reads = new Reads();
	reads.bind(exposed.name, { table: "rooms", definition: rooms }, {});
	const specifications = [
		query(rowsTable),
		query(rowsTable).join(exposed, (row) => ({ id: row.group })),
		query(rowsTable).where((row) => exists(exposed, { id: row.group })),
		query(rooms),
	];
	const opened = specifications.map((query) => {
		const read = new Read(new ReadPlan(query, query.table.name, {}, "count", reads), { kind: "count" }, { adopt() {} });
		reads.add(read);
		return read;
	});
	expect(new Set(reads.onHostKind(Room.kind))).toEqual(new Set([opened[1], opened[2], opened[3]]));
	expect(reads.onHostKind("another-kind")).toEqual([]);
	reads.delete(opened[1]!);
	expect(new Set(reads.onHostKind(Room.kind))).toEqual(new Set([opened[2], opened[3]]));
});

it("column-set rebinding transfers ownership and a stale owner cannot remove its replacement", () => {
	const reads = new Reads(),
		first = {},
		second = {},
		unrelated = {};
	const binding = { table: "groups:first", definition: groupTable };
	let notifications = 0;
	reads.bind(groups.name, binding, first);
	const detach = reads.watch(groups.name, () => notifications++);
	reads.bind(groups.name, binding, first);
	expect(notifications).toBe(0);
	reads.bind(groups.name, binding, second);
	expect(reads.boundBy(first)).toEqual([]);
	expect(reads.boundBy(second)).toEqual([groups.name]);
	expect(notifications).toBe(1);
	reads.unbind(groups.name, first);
	expect(reads.get(groups.name)).toMatchObject(binding);
	expect(notifications).toBe(1);
	expect(() => reads.bind(groups.name, { ...binding, table: "groups:other" }, unrelated)).toThrow(
		/exposed by tables "groups:first" and "groups:other"/,
	);
	expect(reads.get(groups.name)).toMatchObject(binding);
	reads.unbind(groups.name, second);
	expect(reads.get(groups.name)).toBeUndefined();
	expect(reads.boundBy(second)).toEqual([]);
	expect(notifications).toBe(2);
	detach();
	reads.bind(groups.name, binding, first);
	expect(notifications).toBe(2);
});

async function fixture(rowDefinition = rowsTable) {
	const opened = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	if (!(opened instanceof ObjectsStore)) throw new Error("Expected the SQLite Store");
	const store = opened,
		errors: unknown[] = [],
		batch = new Batch((error) => errors.push(error), undefined);
	const owner = {
		label: "reader",
		scope: {},
		assertLive() {},
		fail(error: Error) {
			throw error;
		},
	};
	await prepareTables(
		[
			{ definition: rowDefinition, table: "reading:rows" },
			{ definition: groupTable, table: "reading:groups" },
		],
		store,
		fence,
		"reading",
		context,
	);
	const rows = new TableHandle(rowDefinition, "reading:rows", store, owner);
	const grouped = new TableHandle(groupTable, "reading:groups", store, owner);
	store.reads.bind(groups.name, { table: grouped.sql.table, definition: groupTable }, owner);
	const queries: OpenQuery[] = [];
	async function open(q: Query, what: ReadKind) {
		const runs: ReadRun[] = [];
		const opened = new OpenQuery(
			{ store, batch },
			{ query: q, table: rows.sql.table, projection: {}, owner: rows },
			what.kind,
			{ rebound: () => void read.load(), closed() {} },
			context,
		);
		const read = opened.read(what, { adopt: (run) => runs.push(run) });
		queries.push(opened);
		await read.load();
		return { opened, read, runs };
	}
	async function commit(handle: TableHandle, edit: (changes: TableChanges) => void) {
		const writes: StagedWrite[] = [],
			changes = new TableChanges(handle, writes);
		edit(changes);
		const refresh = new ReadRefresh(store.reads, [handle.sql.table], () => changes.changes(), context);
		await store.commit(
			[...writes, refresh.write],
			{ admit: () => true, adopt: () => batch.commit(() => refresh.adopt(), context) },
			context,
		);
	}
	return {
		store,
		batch,
		owner,
		errors,
		rows,
		grouped,
		open,
		commit,
		async close() {
			for (const opened of queries) opened.close();
			await store.close(context);
		},
	};
}

it("keeps limited, joined, existence and count reads equal to fresh SQL after mixed commits", async () => {
	const f = await fixture();
	try {
		const q = query(rowsTable).where((row) => exists(groups, { id: row.group }, (group) => eq(group.active, true)));
		const joined = query(rowsTable)
			.join(groups, (row) => ({ id: row.group }))
			.where((_, group) => eq(group.active, true));
		const live = [
			await f.open(q, { kind: "rows", range: { limit: 3 } }),
			await f.open(q, { kind: "count" }),
			await f.open(joined, { kind: "rows", range: { after: [3], through: [10], limit: 4 } }),
		];
		for (let i = 0; i < 96; i++) {
			const id = (i * 7) % 13,
				group = `g${i % 4}`;
			if (i % 4 === 0) await f.commit(f.grouped, (change) => change.put({ id: group, active: i % 8 === 0 }));
			else if (i % 7 === 0) await f.commit(f.rows, (change) => change.delete({ id }));
			else if (i % 5 === 0) await f.commit(f.rows, (change) => change.update({ id }, { note: `updated ${i}` }));
			else await f.commit(f.rows, (change) => change.put({ id, group, note: `row ${i}` }));
			for (const { read, runs } of live) {
				const latest = runs.at(-1)!;
				const fresh = await f.store.read((executor) => read.read!.fetch(executor, context), context);
				expect(latest.kind).toBe(fresh.kind);
				if (fresh.kind === "rows" && latest.kind === "rows") expect(latest.result.rows).toEqual(fresh.result.rows);
				else expect(latest).toEqual(fresh);
			}
		}
		expect(f.errors).toEqual([]);
	} finally {
		await f.close();
	}
});

it("nested existence filters follow changes on a joined side in both ordered rows and counts", async () => {
	const indexedRows = defineTable("indexed-rows", {
		version: 1,
		columns: { id: int(), group: str(), note: str() },
		key: ["id"],
		indexes: { grouped: ["group"] },
	});
	const f = await fixture(indexedRows);
	try {
		await f.commit(f.grouped, (change) => {
			change.put({ id: "g1", active: false });
			change.put({ id: "g2", active: true });
		});
		await f.commit(f.rows, (change) => {
			change.put({ id: 1, group: "g2", note: "one" });
			change.put({ id: 2, group: "g1", note: "two" });
			change.put({ id: 3, group: "g2", note: "three" });
			change.put({ id: 4, group: "missing", note: "four" });
		});
		const selected = query(indexedRows)
			.join(groups, (row) => ({ id: row.group }))
			.where((_, group) =>
				exists(groups, { id: group.id }, (inner) =>
					exists(groups, { id: inner.id }, (deepest) => eq(deepest.active, true)),
				),
			)
			.orderBy((_, group) => group.id);
		const rows = await f.open(selected, { kind: "rows", range: { limit: 10 } });
		const count = await f.open(selected, { kind: "count" });
		const check = async (expected: number[]) => {
			const latest = rows.runs.at(-1);
			if (latest?.kind !== "rows") throw new Error("Expected live rows");
			expect(latest.result.rows.map((row) => row.id)).toEqual(expected);
			expect(count.runs.at(-1)).toMatchObject({ kind: "count", count: expected.length });
			const fresh = await f.store.read((executor) => rows.read.read!.fetch(executor, context), context);
			expect(latest).toEqual(fresh);
		};
		await check([1, 3]);
		await f.commit(f.grouped, (change) => change.update({ id: "g1" }, { active: true }));
		await check([2, 1, 3]);
		await f.commit(f.grouped, (change) => change.update({ id: "g2" }, { active: false }));
		await check([2]);
		expect(f.errors).toEqual([]);
	} finally {
		await f.close();
	}
});

it("disjunctions and negated existence stay live when a prefix has no Unicode upper bound", async () => {
	const f = await fixture();
	try {
		await f.commit(f.grouped, (change) => {
			change.put({ id: "g1", active: true });
			change.put({ id: "g2", active: false });
		});
		await f.commit(f.rows, (change) => {
			change.put({ id: 1, group: "g1", note: "\u{10ffff}first" });
			change.put({ id: 2, group: "g2", note: "\u{10ffff}second" });
			change.put({ id: 3, group: "g1", note: "below the prefix" });
			change.put({ id: 4, group: "missing", note: "unmatched group" });
		});
		const selected = query(rowsTable).where((row) =>
			or(
				and(
					prefix(row.note, "\u{10ffff}"),
					exists(groups, { id: row.group }, (group) => or(eq(group.active, true), not(eq(group.id, "g2")))),
				),
				not(exists(groups, { id: row.group })),
			),
		);
		const live = await f.open(selected, { kind: "rows", range: { limit: 10 } });
		const check = (ids: number[]) => {
			const latest = live.runs.at(-1);
			if (latest?.kind !== "rows") throw new Error("Expected selected rows");
			expect(latest.result.rows.map((row) => row.id)).toEqual(ids);
		};
		check([1, 4]);
		await f.commit(f.grouped, (change) => change.update({ id: "g2" }, { active: true }));
		check([1, 2, 4]);
		await f.commit(f.rows, (change) => change.update({ id: 3 }, { note: "\u{10ffff}" }));
		check([1, 2, 3, 4]);
		expect(f.errors).toEqual([]);
	} finally {
		await f.close();
	}
});

it("invalidates a run after rebinding and never lets that old commit heal its failure", async () => {
	const f = await fixture();
	try {
		await f.commit(f.grouped, (changes) => changes.put({ id: "g", active: true }));
		const q = query(rowsTable).where((row) => exists(groups, { id: row.group }));
		const { read, runs } = await f.open(q, { kind: "rows", range: { limit: 4 } });
		const writes: StagedWrite[] = [],
			changes = new TableChanges(f.rows, writes);
		changes.put({ id: 1, group: "g", note: "saved" });
		const refresh = new ReadRefresh(f.store.reads, [f.rows.sql.table], () => changes.changes(), context);
		const paused = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		const committed = f.store.commit(
			[
				...writes,
				refresh.write,
				{
					order: "write",
					apply: async () => {
						paused.resolve();
						await release.promise;
						return [];
					},
				},
			],
			{ admit: () => true, adopt: () => f.batch.commit(() => refresh.adopt(), context) },
			context,
		);
		await paused.promise;
		f.store.reads.unbind(groups.name, f.owner);
		expect(runs.at(-1)).toMatchObject({ kind: "failed", error: { code: "unavailable" } });
		const failedCount = runs.length;
		release.resolve();
		await committed;
		expect(runs).toHaveLength(failedCount);
		f.store.reads.bind(groups.name, { table: f.grouped.sql.table, definition: groupTable }, f.owner);
		await read.load();
		expect(runs.at(-1)).toMatchObject({ kind: "rows", result: { rows: [{ id: 1, group: "g", note: "saved" }] } });
	} finally {
		await f.close();
	}
});

it("keeps tentative results inside their backend transaction and forgets only adopted state", async () => {
	const f = await fixture();
	try {
		const plan = new ReadPlan(query(rowsTable), f.rows.sql.table, {}, "count", f.store.reads);
		const read = new Read(plan, { kind: "count" }, { adopt() {} });
		read.adopt({ kind: "count", count: 1 });
		await f.store.readTransaction(async (tx) => {
			read.ran(tx, { kind: "count", count: 2 });
			expect(read.latest(tx)).toEqual({ kind: "count" });
		}, context);
		await f.store.readTransaction(async (tx) => {
			expect(read.latest(tx)).toEqual({ kind: "count" });
			read.forget();
			expect(read.latest(tx)).toBeUndefined();
		}, context);
	} finally {
		await f.close();
	}
});

it("a held table keeps its last read value until the committed replacement can be loaded", async () => {
	const f = await fixture();
	try {
		await f.commit(f.rows, (changes) => changes.put({ id: 1, group: "g", note: "before migration" }));
		const { read, runs } = await f.open(query(rowsTable), { kind: "rows", range: { limit: 10 } });
		expect(runs.at(-1)).toMatchObject({ kind: "rows", result: { rows: [{ note: "before migration" }] } });
		f.store.reads.hold(f.rows.sql.table);
		await f.commit(f.rows, (changes) => changes.update({ id: 1 }, { note: "after migration" }));
		expect(await read.load()).toBeUndefined();
		expect(runs).toHaveLength(1);
		expect(await f.rows.get({ id: 1 }, context)).toMatchObject({ note: "after migration" });
		f.store.reads.ready(f.rows.sql.table);
		await read.load();
		expect(runs.at(-1)).toMatchObject({ kind: "rows", result: { rows: [{ note: "after migration" }] } });
		expect(f.errors).toEqual([]);
	} finally {
		await f.close();
	}
});

it("closed query readers ignore repeated registration and loading without publishing again", async () => {
	const f = await fixture();
	try {
		await f.commit(f.rows, (change) => change.put({ id: 1, group: "g", note: "kept" }));
		const { opened, read, runs } = await f.open(query(rowsTable), { kind: "count" });
		expect(runs).toEqual([{ kind: "count", count: 1 }]);
		opened.close();
		opened.close();
		read.close();
		read.register();
		expect(await read.load()).toBeUndefined();
		const later = opened.read({ kind: "count" }, { adopt: (run) => runs.push(run) });
		expect(await later.load()).toBeUndefined();
		later.close();
		later.close();
		await f.commit(f.rows, (change) => change.put({ id: 2, group: "g", note: "also kept" }));
		expect(runs).toEqual([{ kind: "count", count: 1 }]);
		expect(opened.closed).toBe(true);
		expect(f.errors).toEqual([]);
	} finally {
		await f.close();
	}
});

it("closing a later query from an earlier rebind prevents a captured rebind callback from reopening it", async () => {
	const f = await fixture();
	let later: OpenQuery | undefined;
	const spec = {
		query: query(rowsTable).where((row) => exists(groups, { id: row.group })),
		table: f.rows.sql.table,
		projection: {},
		owner: f.rows,
	};
	const site = { store: f.store, batch: f.batch };
	const first = new OpenQuery(site, spec, "count", { rebound: () => later?.close(), closed() {} }, context);
	let laterRebounds = 0;
	later = new OpenQuery(
		site,
		spec,
		"count",
		{
			rebound: () => {
				laterRebounds++;
			},
			closed() {},
		},
		context,
	);
	try {
		f.store.reads.unbind(groups.name, f.owner);
		expect(first.compiled.kind).toBe("failed");
		expect(later.closed).toBe(true);
		expect(laterRebounds).toBe(0);
		expect(await later.read({ kind: "count" }, { adopt() {} }).load()).toBeUndefined();
		expect(f.errors).toEqual([]);
	} finally {
		first.close();
		later.close();
		await f.close();
	}
});

it("a live query reports a missing binding and detachment prevents later loads from reopening it", async () => {
	const f = await fixture();
	const errors: unknown[] = [];
	const live = new LiveQuery(
		{ store: f.store, batch: f.batch },
		{ label: "live query", report: (error) => errors.push(error) },
		{ kind: "count" },
	);
	const target = {
		spec: {
			query: query(rowsTable).where((row) => exists(groups, { id: row.group })),
			table: f.rows.sql.table,
			projection: {},
			owner: f.rows,
		},
		decode: () => null,
	};
	const detached = new Error("Query owner closed");
	try {
		expect(() => live.value).toThrow(expect.objectContaining({ code: "not_ready" }));
		await live.load(target, context);
		expect(live.value).toBe(0);
		f.store.reads.unbind(groups.name, f.owner);
		await expect(live.load(target, context)).rejects.toMatchObject({ code: "unavailable" });
		live.detach(detached);
		live.fail(new Error("Late failure after detachment"), context);
		expect(await live.read(target, context)).toBeUndefined();
		expect(() => live.value).toThrow(detached);
		expect(live.detached).toBe(true);
		expect(errors).toHaveLength(1);
		expect(f.errors).toEqual([]);
	} finally {
		live.detach(detached);
		await f.close();
	}
});

it("publishes one source frame per batch and retains the last value through a failure episode", async () => {
	const reports: unknown[] = [],
		calls: WatchCall<JsonValue>[] = [];
	const batch = new Batch((error) => reports.push(error), undefined);
	class Values extends FramedSource {
		put(value: JsonValue) {
			this.set(value);
		}
		break(error: Error) {
			this.failWith(error);
		}
		stop(error: Error) {
			this.end(error);
		}
	}
	const source = new Values(batch, { label: "values", report: (error) => reports.push(error) });
	batch.within(() => source.put(1), context);
	const watch = await source.watch(context);
	const first = Promise.withResolvers<void>(),
		failed = Promise.withResolvers<void>(),
		recovered = Promise.withResolvers<void>();
	watch.start(async (call) => {
		calls.push(call);
		if (call.kind === "failed") failed.resolve();
		else if (call.value === 3) first.resolve();
		else if (call.value === 9) recovered.resolve();
	});
	batch.within(() => {
		source.put(2);
		source.put(3);
	}, context);
	await first.promise;
	expect(calls).toMatchObject([{ kind: "value", value: 3 }]);
	const failure = new Error("read failed");
	batch.within(() => {
		source.break(failure);
		source.break(failure);
	}, context);
	await failed.promise;
	expect(source.start()).toEqual({ kind: "failed", error: failure, last: 3 });
	expect(reports).toEqual([failure]);
	batch.within(() => source.put(9), context);
	await recovered.promise;
	expect(calls.at(-1)).toMatchObject({ kind: "value", value: 9, ops: [["r", 9]] });
	const ended = new Error("ended");
	source.stop(ended);
	expect(() => source.value).toThrow(ended);
	expect(source.detached).toBe(true);
});

it.each(["count", "rows"] as const)(
	"a %s read turns a database failure into a failed result and accepts a later successful run",
	async (kind) => {
		const database = await openNodeSqliteDatabase(":memory:");
		try {
			await database.run('CREATE TABLE "reading" ("id" INTEGER PRIMARY KEY)');
			await database.run('INSERT INTO "reading" ("id") VALUES (1), (2)');
			const table = defineTable("rows", { version: 1, columns: { id: int() }, key: ["id"] });
			const what: ReadKind = kind === "count" ? { kind: "count" } : { kind: "rows", range: { limit: 10 } };
			const published: ReadRun[] = [];
			const read = new Read(new ReadPlan(query(table), "reading", {}, kind, new Reads()), what, {
				adopt: (run) => published.push(run),
			});
			const error = new Error("database read unavailable");
			const broken: ReadExecutor = {
				get: async () => {
					throw error;
				},
				all: async () => {
					throw error;
				},
			};
			const failed = await read.run(broken, context);
			expect(failed).toEqual({ kind: "failed", error });
			read.adopt(failed);
			expect(read.latest(database)).toBeUndefined();
			const recovered = await read.run(database, context);
			if (kind === "count") expect(recovered).toEqual({ kind: "count", count: 2 });
			else expect(recovered).toMatchObject({ kind: "rows", result: { rows: [{ id: 1 }, { id: 2 }], more: false } });
			read.adopt(recovered);
			if (recovered.kind === "rows") expect(read.latest(database)).toBe(recovered.result.kept);
			else expect(read.latest(database)).toEqual({ kind: "count" });
			expect(published).toEqual([failed, recovered]);
		} finally {
			await database.close();
		}
	},
);
