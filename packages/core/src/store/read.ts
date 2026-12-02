import type { Context } from "@ark/core/context";
import type { SqliteExecutor, SqliteValue } from "@ark/core/sqlite";
import { coreMetrics } from "../telemetry/instrumentation.ts";
import type { Position, Range, ReadPlan, StoredRead, Use } from "./read-plan.ts";

export type KeptRows = {
	readonly kind: "rows";
	readonly keys: ReadonlySet<unknown>;
	readonly paired: ReadonlyMap<Use, ReadonlySet<unknown>>;
	readonly past: Position | undefined;
};
export type Kept = KeptRows | { readonly kind: "count" };
const counted: Kept = { kind: "count" };
export type ReadResult = {
	readonly rows: readonly StoredRead[];
	readonly more: boolean;
	readonly kept: KeptRows;
	readonly ids: readonly unknown[] | undefined;
};
export type ReadRun =
	| { readonly kind: "rows"; readonly result: ReadResult }
	| { readonly kind: "count"; readonly count: number }
	| { readonly kind: "failed"; readonly error: unknown };
export type ReadExecutor = Pick<SqliteExecutor, "all" | "get">;
export type ReadSink = { adopt(run: ReadRun): void };
export type ReadKind = { readonly kind: "rows"; readonly range: Range } | { readonly kind: "count" };

export interface RunSink {
	adopt(run: ReadRun, read: Read): void;
}
export interface KeptKeysWatcher {
	kept(read: Read): void;
}
export class Read {
	readonly registration: number;
	#watcher: KeptKeysWatcher | undefined;
	readonly plan: ReadPlan;
	readonly what: ReadKind;
	readonly sink: RunSink;
	#adopted: Kept | undefined;
	#tentative: { readonly transaction: SqliteExecutor; readonly run: ReadRun } | undefined;
	constructor(plan: ReadPlan, what: ReadKind, sink: RunSink, registration = 0) {
		this.plan = plan;
		this.what = what;
		this.sink = sink;
		this.registration = registration;
	}
	know(rows: readonly StoredRead[]): void {
		const range = (this.what as Extract<ReadKind, { readonly kind: "rows" }>).range;
		this.#adopted = this.#result(rows, { ...range, limit: Math.max(range.limit, rows.length) }).kept;
		this.#watcher?.kept(this);
	}
	forget(): void {
		this.#adopted = undefined;
		this.#watcher?.kept(this);
	}
	watchKept(watcher: KeptKeysWatcher | undefined): void {
		this.#watcher = watcher;
	}
	kept(): readonly ReadonlySet<unknown>[] | undefined {
		const adopted = this.#adopted;
		const tentative = this.#tentative?.run;
		if (adopted?.kind !== "rows" || (tentative && tentative.kind !== "rows")) return;
		return tentative ? [adopted.keys, tentative.result.kept.keys] : [adopted.keys];
	}
	latest(transaction: SqliteExecutor): Kept | undefined {
		return this.#tentative?.transaction === transaction ? keep(this.#tentative.run) : this.#adopted;
	}
	async run(executor: ReadExecutor, context: Context): Promise<ReadRun> {
		try {
			return await this.fetch(executor, context);
		} catch (error) {
			return { kind: "failed", error };
		}
	}
	async fetch(executor: ReadExecutor, context: Context): Promise<ReadRun> {
		const metrics = coreMetrics(context.telemetry.metrics);
		metrics.counter("objects.query.runs").add(1);
		if (this.what.kind === "count") {
			const statement = this.plan.count();
			const row = await executor.get<{ readonly count: number }>(statement.sql, ...statement.params);
			return { kind: "count", count: row?.count ?? 0 };
		}
		const range = this.what.range,
			statement = this.plan.select({ ...range, limit: range.limit + 1 });
		const rows = await executor.all<StoredRead>(statement.sql, ...statement.params);
		metrics.counter("objects.query.rows").add(rows.length);
		return { kind: "rows", result: this.#result(rows, range) };
	}
	ran(transaction: SqliteExecutor, run: ReadRun): void {
		this.#tentative = { transaction, run };
		this.#watcher?.kept(this);
	}
	adopt(run: ReadRun): void {
		if (this.#tentative?.run === run) this.#tentative = undefined;
		this.#adopted = keep(run);
		this.#watcher?.kept(this);
		this.sink.adopt(run, this);
	}
	probed(result: KeptRows): Range {
		const range = (this.what as Extract<ReadKind, { readonly kind: "rows" }>).range;
		return { ...range, ...(result.past === undefined ? {} : { through: result.past }), limit: 1 };
	}
	#result(stored: readonly StoredRead[], range: Range): ReadResult {
		const ids: unknown[] | undefined = this.plan.query.table.key.length > 1 ? [] : undefined;
		const keys = new Set<unknown>(),
			paired = new Map<Use, Set<unknown>>();
		for (const use of this.plan.uses) if (use.role !== "own" && use.pairs !== undefined) paired.set(use, new Set());
		// Keep the extra fetched row in the proof sets: it fixes the boundary of a limited read.
		for (const row of stored) {
			const id = identity(this.plan.query.table.key, row);
			keys.add(id);
			ids?.push(id);
			for (const [use, values] of paired) values.add(identity(use.pairs!, row));
		}
		const more = stored.length > range.limit;
		return {
			rows: more ? stored.slice(0, range.limit) : stored,
			ids,
			more,
			kept: {
				kind: "rows",
				keys,
				paired,
				past: more ? this.plan.order.columns.map((name) => stored[range.limit]![name]!) : undefined,
			},
		};
	}
}
export function identity(
	columns: readonly string[],
	row: { readonly [column: string]: SqliteValue | undefined },
): unknown {
	if (columns.length === 1) {
		const value = row[columns[0]!]!;
		return typeof value === "bigint" ? Number(value) : value;
	}
	return identityOf(columns.map((name) => row[name]!));
}
export function identityOf(values: readonly SqliteValue[]): unknown {
	const normalized = values.some((value) => typeof value === "bigint")
		? values.map((value) => (typeof value === "bigint" ? Number(value) : value))
		: values;
	return normalized.length === 1 ? normalized[0] : JSON.stringify(normalized);
}

function keep(run: ReadRun): Kept | undefined {
	return run.kind === "failed" ? undefined : run.kind === "count" ? counted : run.result.kept;
}
