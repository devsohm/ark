import type { Context } from "@ark/core/context";
import type { SqliteValue } from "@ark/core/sqlite";
import { ObjectsError } from "../data/index.ts";
import { invalid } from "../data/internal.ts";
import type { Columns, RowOf } from "./columns.ts";
import { listedValues } from "./expression.ts";
import type { Query } from "./query.ts";
import { readPage } from "./page.ts";
import { ReadPlan } from "./read-plan.ts";
import { TableSql } from "./sql.ts";
import type { ObjectsStore } from "./store.ts";
import type { KeyOf, TableDefinition } from "./table.ts";

export type Page<T> = { readonly items: T[]; readonly next?: string };
export type PageOptions = { readonly after?: string };
export interface Table<C extends Columns, K extends readonly string[]> {
	page(q: Query<C, K>, limit: number, context: Context, options?: PageOptions): Promise<Page<RowOf<C>>>;
	rows(q: Query<C, K>, context: Context): AsyncIterable<RowOf<C>>;
	get(key: KeyOf<C, K>, context: Context): Promise<RowOf<C> | undefined>;
	count(q: Query<C, K>, context: Context): Promise<number>;
}
export type TableOf<D> = D extends TableDefinition<infer C, infer K> ? Table<C, K> : never;
export type TableOwner = {
	readonly label: string;
	readonly scope: object;
	assertLive(): void;
	fail(error: ObjectsError): void;
};
export function rowsPage(q: Pick<Query, "condition">): number {
	// Each page binds every list again. A larger batch avoids repeating that work for every 100 rows.
	return Math.max(100, q.condition === undefined ? 0 : listedValues(q.condition));
}

export async function* pagedRows<T>(
	q: Pick<Query, "condition">,
	read: (limit: number, options: PageOptions) => Promise<Page<T>>,
): AsyncIterable<T> {
	const limit = rowsPage(q);
	let next: string | undefined;
	for (;;) {
		const page = await read(limit, next === undefined ? {} : { after: next });
		yield* page.items;
		if (page.next === undefined) return;
		next = page.next;
	}
}
export class TableHandle implements Table<Columns, readonly string[]> {
	readonly definition: TableDefinition;
	readonly sql: TableSql;
	readonly store: ObjectsStore;
	readonly owner: TableOwner;
	constructor(definition: TableDefinition, sqlName: string, store: ObjectsStore, owner: TableOwner) {
		this.definition = definition;
		this.store = store;
		this.owner = owner;
		this.sql = new TableSql(sqlName, definition.columns, definition.rows.physical, definition.key);
	}
	#assertQuery(q: Query): void {
		if (q.table !== this.definition)
			throw invalid("args", `${this.owner.label}: a query of table "${q.table.name}" run on "${this.definition.name}"`);
	}
	decode(stored: Readonly<Record<string, SqliteValue>>, context: Context): RowOf<Columns> {
		try {
			return this.definition.rows.decode(stored, context) as RowOf<Columns>;
		} catch (error) {
			const failure =
				error instanceof ObjectsError
					? error
					: new ObjectsError({ code: "unavailable", message: String(error) }, { cause: error });
			this.owner.fail(failure);
			throw failure;
		}
	}
	async get(key: unknown, context: Context): Promise<RowOf<Columns> | undefined> {
		this.owner.assertLive();
		this.assertVersion();
		const encoded = this.definition.rows.key(key, "get");
		const row = await this.store.read(
			(executor) => executor.get<Record<string, SqliteValue>>(this.sql.get, ...encoded.params),
			context,
		);
		return row === undefined ? undefined : this.decode(row, context);
	}
	async page(q: Query, limit: number, context: Context, options: PageOptions = {}): Promise<Page<RowOf<Columns>>> {
		const page = await readPage(this.store, this.#plan(q, "rows"), limit, options.after, context);
		const items = page.stored.map((row) => this.decode(row, context));
		return page.next === undefined ? { items } : { items, next: page.next };
	}
	rows(q: Query, context: Context): AsyncIterable<RowOf<Columns>> {
		return pagedRows(q, (limit, options) => this.page(q, limit, context, options));
	}
	async count(q: Query, context: Context): Promise<number> {
		const statement = this.#plan(q, "count").count();
		return (
			(
				await this.store.read(
					(executor) => executor.get<{ count: number }>(statement.sql, ...statement.params),
					context,
				)
			)?.count ?? 0
		);
	}
	#plan(q: Query, shape: "rows" | "count"): ReadPlan {
		this.owner.assertLive();
		this.assertVersion();
		this.#assertQuery(q);
		if (q.joined !== undefined)
			throw invalid("args", `${this.owner.label}: a joined query is read as a named query, not through a table`);
		return new ReadPlan(q, this.sql.table, {}, shape, this.store.reads);
	}
	assertVersion(): void {
		const version = this.store.tableVersion(this.sql.table);
		if (version !== undefined && version > this.definition.version)
			throw new ObjectsError({
				code: "released",
				reason: "version",
				message: `${this.owner.label}: table "${this.definition.name}" of version ${this.definition.version}; the store has version ${version}`,
			});
	}
}
