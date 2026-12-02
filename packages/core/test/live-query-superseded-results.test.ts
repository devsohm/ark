import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../src/context/index.ts";
import { int } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { Batch } from "../src/state/internal.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { eq } from "../src/store/expression.ts";
import { LiveQuery, type LiveTarget } from "../src/store/live-query.ts";
import { SharedRead, SharedReads } from "../src/store/shared-read.ts";
import { defineColumns } from "../src/store/column-set.ts";
import { query } from "../src/store/query.ts";
import { ReadRefresh } from "../src/store/reads.ts";
import type { StagedWrite } from "../src/store/step.ts";
import { openStore, ObjectsStore } from "../src/store/store.ts";
import { defineTable } from "../src/store/table.ts";
import { TableChanges } from "../src/store/table-changes.ts";
import { TableHandle } from "../src/store/table-handle.ts";
import { prepareTables } from "../src/store/table-migration.ts";

test("an unstarted shared read can rebind and closing it prevents a later subscription from reading", async () => {
	const columns = defineColumns("unstarted.values", { columns: { id: int() }, key: ["id"] });
	const rows = defineTable("values", { version: 1, columns: columns.columns, key: ["id"], exposes: columns });
	const own = defineTable("own", { version: 1, columns: { id: int() }, key: ["id"] });
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected a native store");
	const owner = {},
		seen: unknown[] = [];
	const read = new SharedRead(
		{ store, batch: new Batch((error) => seen.push(error), undefined) },
		context,
		{ kind: "count" },
		{
			spec: { query: query(own).join(columns, (row) => ({ id: row.id })), table: "own", projection: {}, owner },
			decode: () => null,
		},
		"",
	);
	try {
		expect(read.query.compiled.kind).toBe("failed");
		store.reads.bind(columns.name, { table: "values", definition: rows }, owner);
		expect(read.query.compiled.kind).toBe("compiled");
		read.query.close();
		await read.subscribe({ adopted: (_, value) => seen.push(value) }, context);
		expect(seen).toEqual([]);
	} finally {
		read.query.close();
		store.reads.unbind(columns.name, owner);
		await store.close(context);
	}
});

test("late committed reads cannot replace a newer target or revive a detached query", async () => {
	const rows = defineTable("rows", { version: 1, columns: { id: int(), n: int() }, key: ["id"] });
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the SQLite store implementation");
	const errors: unknown[] = [],
		report = (error: unknown) => errors.push(error),
		batch = new Batch(report, undefined),
		owner = { label: "query-target", scope: {}, assertLive() {}, fail: report },
		fence = { admit: () => true, adopt() {} };
	const live = new LiveQuery(
		{ store, batch },
		{ label: owner.label, report },
		{
			kind: "rows",
			range: { limit: 10 },
			present: (values) => values,
		},
	);
	const shared = new SharedReads();
	const noMetrics = withTelemetry({ ...context.telemetry, metrics: undefined }, context);
	const target = (id: number): LiveTarget => ({
		sharing: { shared, args: String(id) },
		spec: { query: query(rows).where((row) => eq(row.id, id)), table: "query-target:rows", projection: {}, owner },
		decode: (row) => Number(row.n),
	});
	try {
		await prepareTables([{ table: "query-target:rows", definition: rows }], store, fence, "query-target", context);
		const table = new TableHandle(rows, "query-target:rows", store, owner),
			initial: StagedWrite[] = [],
			changes = new TableChanges(table, initial);
		changes.put({ id: 1, n: 10 });
		changes.put({ id: 2, n: 20 });
		await store.commit(initial, fence, context);
		await Promise.all([live.load(target(1), noMetrics), live.load(target(1), noMetrics)]);
		expect(live.value).toEqual([10]);
		await live.load(target(1), noMetrics);
		const retained = new ReadRefresh(
			store.reads,
			["query-target:rows"],
			() => [{ table: "query-target:rows", kind: "bulk", assigned: undefined }],
			context,
		);
		const retainedWrites: StagedWrite[] = [];
		new TableChanges(table, retainedWrites).update({ id: 1 }, { n: 11 });
		await store.commit(
			[...retainedWrites, retained.write],
			{ admit: () => true, adopt: () => batch.within(() => retained.adopt(), context) },
			context,
		);
		expect(live.value).toEqual([11]);
		const transient = new LiveQuery(
			{ store, batch },
			{ label: "transient query", report },
			{ kind: "rows", range: { limit: 10 }, present: (values) => values },
		);
		let earlier: Promise<void> | undefined, later: Promise<void> | undefined;
		batch.commit(
			() =>
				batch.flushing(() => {
					earlier = transient.load(target(1), noMetrics);
					later = transient.load(target(2), noMetrics);
				}),
			context,
		);
		await Promise.all([earlier, later]);
		expect(transient.value).toEqual([20]);
		transient.detach(new Error("The transient reader left"));
		const discarded = new LiveQuery(
			{ store, batch },
			{ label: "discarded query", report },
			{ kind: "rows", range: { limit: 10 }, present: (values) => values },
		);
		const discardedError = new Error("The queued reader left");
		let queued: Promise<void> | undefined;
		batch.commit(
			() =>
				batch.flushing(() => {
					queued = discarded.load(target(1), noMetrics);
					discarded.detach(discardedError);
				}),
			context,
		);
		await queued;
		expect(() => discarded.value).toThrow(discardedError);
		const refresh = new ReadRefresh(
			store.reads,
			["query-target:rows"],
			() => [{ table: "query-target:rows", kind: "bulk", assigned: undefined }],
			context,
		);
		const writes: StagedWrite[] = [];
		new TableChanges(table, writes).update({ id: 1 }, { n: 99 });
		await store.commit([...writes, refresh.write], fence, context);
		await live.load(target(2), context);
		expect(live.value).toEqual([20]);
		batch.within(() => refresh.adopt(), context);
		expect(live.value).toEqual([20]);
		const next = new ReadRefresh(
			store.reads,
			["query-target:rows"],
			() => [{ table: "query-target:rows", kind: "bulk", assigned: undefined }],
			context,
		);
		const following: StagedWrite[] = [];
		new TableChanges(table, following).update({ id: 2 }, { n: 21 });
		await store.commit(
			[...following, next.write],
			{ admit: () => true, adopt: () => batch.within(() => next.adopt(), context) },
			context,
		);
		expect(live.value).toEqual([21]);
		expect(await table.get({ id: 1 }, context)).toEqual({ id: 1, n: 99 });
		const final = new ReadRefresh(
			store.reads,
			["query-target:rows"],
			() => [{ table: "query-target:rows", kind: "bulk", assigned: undefined }],
			context,
		);
		const last: StagedWrite[] = [];
		new TableChanges(table, last).update({ id: 2 }, { n: 22 });
		await store.commit([...last, final.write], fence, context);
		const ended = new Error("Query was detached before its committed refresh was adopted");
		live.detach(ended);
		batch.within(() => final.adopt(), context);
		expect(() => live.value).toThrow(ended);
		expect(await table.get({ id: 2 }, context)).toEqual({ id: 2, n: 22 });
		expect(errors).toEqual([]);
	} finally {
		live.detach(new Error("Query test ended"));
		await store.close(context);
	}
});
