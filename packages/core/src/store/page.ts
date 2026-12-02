import type { Context } from "@ark/core/context";
import { invalid } from "../data/internal.ts";
import { decodeCursor, encodeCursor } from "./query.ts";
import type { ReadPlan, StoredRead } from "./read-plan.ts";
import type { ObjectsStore } from "./store.ts";

export type StoredPage = { readonly stored: StoredRead[]; readonly next?: string };
export async function readPage(
	store: ObjectsStore,
	plan: ReadPlan,
	limit: number,
	after: string | undefined,
	context: Context,
): Promise<StoredPage> {
	const { query, table, order } = plan;
	if (!Number.isSafeInteger(limit) || limit < 1)
		throw invalid("args", `${query.table.name}: limit is a positive integer`);
	const position =
		after === undefined ? undefined : decodeCursor(query.table, table, order, after, (name) => query.column(name));
	const statement = plan.select({ ...(position === undefined ? {} : { after: position }), limit: limit + 1 });
	const stored = await store.read((executor) => executor.all<StoredRead>(statement.sql, ...statement.params), context);
	if (stored.length <= limit) return { stored };
	stored.length = limit;
	return {
		stored,
		next: encodeCursor(
			table,
			order,
			order.columns.map((name) => stored[limit - 1]![name]!),
		),
	};
}
