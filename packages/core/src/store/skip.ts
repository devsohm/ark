import type { Context } from "@ark/core/context";
import { coreMetrics } from "../telemetry/instrumentation.ts";
import { identityOf, type Read } from "./read.ts";
import type { Step } from "./step.ts";
import type { SqliteValue } from "@ark/core/sqlite";

export type Change =
	| {
			readonly table: string;
			readonly kind: "put" | "update" | "delete";
			readonly key: { readonly [column: string]: SqliteValue };
			readonly assigned: readonly string[] | undefined;
	  }
	| { readonly table: string; readonly kind: "bulk"; readonly assigned: readonly string[] | undefined };
export type KeyedChange = Exclude<Change, { readonly kind: "bulk" }>;
const PROBES_PER_READ = 8;
export async function skips(read: Read, changes: readonly Change[], step: Step, context: Context): Promise<boolean> {
	const latest = read.latest(step.executor);
	if (latest === undefined) return false;
	const result = latest.kind === "rows" ? latest : undefined;
	let probes = PROBES_PER_READ;
	for (const change of changes)
		for (const use of read.plan.uses) {
			if (use.table !== change.table) continue;
			const assigns = (columns: ReadonlySet<string>): boolean =>
				change.assigned === undefined || change.assigned.some((name) => columns.has(name));
			if (change.kind !== "put" && change.kind !== "delete" && !assigns(use.depends)) continue;
			if (change.kind === "bulk" || result === undefined || !use.stable) return false;
			const values = use.pairedBy.map((name) => change.key[name]!);
			const fetched = use.role === "own" ? result.keys : result.paired.get(use);
			if (fetched === undefined || fetched.has(identityOf(values))) return false;
			if (use.role !== "exists" && (change.kind === "delete" || (change.kind === "update" && !assigns(use.enters))))
				continue;
			if (!use.keyed || probes-- === 0) return false;
			coreMetrics(context.telemetry.metrics).counter("objects.query.probes").add(1);
			const statement = read.plan.probe(read.probed(result), use.pairs!, values);
			if (await step.get<{ readonly found: number }>(statement.sql, ...statement.params)) return false;
		}
	return true;
}
