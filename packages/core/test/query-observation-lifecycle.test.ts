import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { int } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { Batch } from "../src/state/batch.ts";
import { defineColumns, defineTable, openStore, sqliteBackend, StoreOwnerTables } from "../src/store/index.ts";
import { query } from "../src/store/query.ts";
import { OpenQuery } from "../src/store/open-query.ts";
import { LiveQuery } from "../src/store/live-query.ts";
import { ReadRefresh } from "../src/store/reads.ts";
import { DecodedRows } from "../src/store/decoded-rows.ts";
import { Claims } from "../src/store/claims.ts";

const definition = defineTable("rows", { version: 1, columns: { id: int(), n: int() }, key: ["id"] });

test("retiring a live query retains its last value while pausing releases it and permits a fresh load", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	const batch = new Batch(() => {}, undefined),
		owner = { label: "lifecycle" };
	const tables = new StoreOwnerTables(store, "lifecycle", owner),
		table = tables.declare(definition);
	const target = {
		spec: { query: query(definition), table: table.sql.table, projection: {}, owner },
		decode: () => null,
	};
	const live = new LiveQuery({ store, batch }, { label: "count", report() {} }, { kind: "count" });
	try {
		await tables.prepare(context);
		await live.load(target, context);
		expect(live.value).toBe(0);
		live.retire();
		expect(live.value).toBe(0);
		batch.within(() => live.pause(), context);
		expect(live.start()).toEqual({ kind: "none" });
		await live.load(target, context);
		expect(live.value).toBe(0);
		live.detach(new Error("owner ended"));
		live.pause();
		expect(live.detached).toBe(true);
	} finally {
		live.detach(new Error("test ended"));
		store.claims.release(owner);
		await store.close(context);
	}
});

test("known-row queries can forget their cache, reload and retire without an object owner", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		batch = new Batch(() => {}, undefined),
		owner = { label: "query" };
	const tables = new StoreOwnerTables(store, "query", owner),
		table = tables.declare(definition),
		runs: unknown[] = [];
	const opened = new OpenQuery(
		{ store, batch },
		{ query: query(definition), table: table.sql.table, projection: {}, owner },
		"rows",
		{
			rebound() {},
			closed() {
				runs.push("closed");
			},
		},
		context,
	);
	try {
		await tables.prepare(context);
		const read = opened.readKnown({ limit: 5 }, [], {
			adopt(run) {
				runs.push(run);
			},
		});
		read.forget();
		expect(await read.load()).toMatchObject({ kind: "rows", result: { rows: [] } });
		expect(runs).toHaveLength(1);
		store.reads.retire(owner);
		store.reads.retire({});
		expect(opened.closed).toBe(true);
		expect(runs.at(-1)).toBe("closed");
		const closedRead = opened.readKnown({ limit: 1 }, [], {
			adopt() {
				throw Error("closed read published");
			},
		});
		closedRead.forget();
		expect(await closedRead.load()).toBeUndefined();
		const refresh = new ReadRefresh(store.reads, [], () => [], context);
		refresh.committed();
		refresh.discarded();
	} finally {
		opened.close();
		store.claims.release(owner);
		await store.close(context);
	}
});

test("a missing query dependency reports a load failure and detached live reads ignore later failures", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		batch = new Batch(() => {}, undefined);
	const columns = defineColumns("missing.rows", { columns: { id: int() }, key: ["id"] }),
		q = query(definition).join(columns, (row) => ({ id: row.id })),
		owner = {};
	const spec = { query: q, table: "query:rows", projection: {}, owner },
		runs: unknown[] = [];
	const opened = new OpenQuery({ store, batch }, spec, "rows", { rebound() {} }, context);
	const live = new LiveQuery({ store, batch }, { label: "live", report() {} }, { kind: "count" });
	try {
		const read = opened.read(
			{ kind: "rows", range: { limit: 1 } },
			{
				adopt(run) {
					runs.push(run);
				},
			},
		);
		expect(await read.load()).toMatchObject({ kind: "failed" });
		expect(runs).toHaveLength(1);
		await expect(live.load({ spec, decode: () => null }, context)).rejects.toThrow();
		const failure = Error("explicit failure");
		live.fail(failure, context);
		expect(live.failure?.error).toBe(failure);
		live.detach(Error("closed"));
		live.fail(Error("ignored"), context);
		expect(live.detached).toBe(true);
		const changed: string[] = [];
		store.reads.bind(columns.name, { table: "query:rows", definition }, owner);
		const stop = store.reads.watch(columns.name, () => changed.push("ready"));
		store.reads.ready("query:rows");
		expect(changed).toEqual([]);
		store.reads.hold("query:rows");
		store.reads.ready("query:rows");
		expect(changed).toEqual(["ready"]);
		store.reads.hold("elsewhere");
		store.reads.ready("elsewhere");
		stop();
		store.reads.unbind(columns.name, owner);
	} finally {
		opened.close();
		live.detach(Error("closed"));
		await store.close(context);
	}
});

for (const keep of ["rows", "values"] as const)
	test(`decoded ${keep} retain equal results and reset cached shapes`, () => {
		const decoded = new DecodedRows(keep),
			owner = {},
			calls: unknown[] = [];
		const target = {
			spec: { query: query(definition), table: "rows", projection: {}, owner },
			decode(row: Readonly<Record<string, unknown>>) {
				calls.push(row);
				return { id: Number(row.id), n: Number(row.n) };
			},
		};
		expect(decoded.decode([], target, context)).toEqual([]);
		const stored = [{ id: 1, n: 2 }],
			first = decoded.decode(stored, target, context);
		expect(decoded.decode(stored, target, context)[0]).toBe(first[0]);
		expect(decoded.decode([{ id: 1, n: 2 }], target, context)[0]).toBe(first[0]);
		expect(decoded.decode([{ id: 1, n: 3 }], target, context)[0]).toEqual({ id: 1, n: 3 });
		decoded.reset();
		expect(decoded.decode([{ id: 1, n: 2 }], target, context, ["stable"])[0]).not.toBe(first[0]);
		expect(calls).toHaveLength(3);
	});

test("claims distinguish ownership assertions and reject changes while replay is locked", () => {
	const claims = new Claims(),
		first = { label: "first" },
		second = { label: "second" };
	claims.table("rows", first);
	claims.documents("app", "docs", first);
	expect(() => claims.assertTable("rows", second)).toThrow("claimed by first");
	expect(() => claims.assertDocuments("app", "docs", second)).toThrow("claimed by first");
	expect(() => claims.assertDocuments("app", "docs", first)).not.toThrow();
	const release = claims.lock();
	expect(() => claims.assertTable("rows", first)).toThrow("while a batch applies");
	release();
	claims.release(first);
	expect(claims.held).toBe(false);
});

test("native query failures are reported and decoder failures can recover with a new target", async () => {
	const { SharedReads, SharedRead } = await import("../src/store/shared-read.ts");
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
		batch = new Batch(() => {}, undefined),
		owner = { label: "query-errors" };
	const tables = new StoreOwnerTables(store, "query-errors", owner),
		table = tables.declare(definition);
	const missing = new OpenQuery(
		{ store, batch },
		{ query: query(definition), table: "missing", projection: {}, owner },
		"rows",
		{ rebound() {} },
		context,
	);
	const live = new LiveQuery(
		{ store, batch },
		{ label: "decode", report() {} },
		{ kind: "rows", range: { limit: 1 }, present: (values) => values },
	);
	const counted = new LiveQuery({ store, batch }, { label: "count", report() {} }, { kind: "count" });
	try {
		await tables.prepare(context);
		await store.commit(
			[
				{
					order: "write",
					async apply(step) {
						return [await table.put(step, table.encode({ id: 1, n: 2 }))];
					},
				},
			],
			{ admit: () => true, adopt() {} },
			context,
		);
		const spec = { query: query(definition), table: table.sql.table, projection: {}, owner },
			failure = Error("decode refused"),
			shared = new SharedReads();
		await expect(
			live.load(
				{
					spec,
					decode() {
						throw failure;
					},
				},
				context,
			),
		).rejects.toBe(failure);
		await live.load({ spec, decode: (row) => Number(row.n) }, context);
		expect(live.value).toEqual([2]);
		await counted.load({ spec, decode: () => null, sharing: { shared, args: "count" } }, context);
		expect(counted.value).toBe(1);
		const pending = new SharedRead(
			{ store, batch },
			context,
			{ kind: "count" },
			{ spec, decode: () => null },
			"pending",
		);
		const archive = store.export(context);
		await archive.next();
		const loaded = pending.subscribe({ adopted() {} }, context);
		pending.rebound();
		pending.query.close();
		await archive.return?.();
		await loaded;
		const read = missing.read({ kind: "rows", range: { limit: 1 } }, { adopt() {} });
		expect(await read.load()).toMatchObject({ kind: "failed" });
	} finally {
		missing.close();
		live.detach(Error("closed"));
		counted.detach(Error("closed"));
		store.claims.release(owner);
		await store.close(context);
	}
});

test("the default decoded-row policy starts with an empty result", () => {
	const rows = new DecodedRows();
	expect(
		rows.decode(
			[],
			{ spec: { query: query(definition), table: "rows", projection: {}, owner: {} }, decode: () => null },
			context,
		),
	).toEqual([]);
});
