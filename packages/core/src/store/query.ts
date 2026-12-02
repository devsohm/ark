import type { SqliteValue } from "@ark/core/sqlite";
import { invalid } from "../data/internal.ts";
import type { Column, Columns, ColumnTypeOf, ValueOf } from "./columns.ts";
import type { ColumnSet } from "./column-set.ts";
import {
	type ColumnRef,
	type Condition,
	type Expected,
	type Scope,
	checkMatch,
	checkNode,
	checkPair,
	compileCondition,
	joinedScope,
	partnerName,
	tableScope,
	type WhereNode,
} from "./expression.ts";
import { checkScalar } from "./rows.ts";
import type { Order } from "./sql.ts";
import type { TableDefinition } from "./table.ts";

export type ColumnRefs<C extends Columns> = {
	readonly [N in keyof C & string]: ColumnRef<ValueOf<C[N]>, ColumnTypeOf<C[N]>>;
};
export type NoColumns = Record<never, never>;
export type Joined = { readonly set: ColumnSet; readonly pairs: readonly (readonly [string, string])[] };
export function query<C extends Columns, K extends readonly string[]>(table: TableDefinition<C, K>): Query<C, K> {
	return new Query(table, undefined, [], undefined);
}
export class Query<
	C extends Columns = Columns,
	K extends readonly string[] = readonly string[],
	J extends Columns = NoColumns,
> {
	readonly table: TableDefinition<C, K>;
	readonly condition: WhereNode | undefined;
	readonly joined: Joined | undefined;
	readonly expected: ReadonlyMap<string, ReadonlyMap<string, Column>>;
	readonly #ordered: readonly string[];
	readonly #direction: "asc" | "desc" | undefined;
	constructor(
		table: TableDefinition<C, K>,
		condition: WhereNode | undefined,
		orderBy: readonly string[],
		direction: "asc" | "desc" | undefined,
		joined?: Joined,
		expected: ReadonlyMap<string, ReadonlyMap<string, Column>> = new Map(),
	) {
		this.table = table;
		this.condition = condition;
		this.#ordered = orderBy;
		this.#direction = direction;
		this.joined = joined;
		this.expected = expected;
	}
	where(fn: (row: ColumnRefs<C>, partner: ColumnRefs<J>) => Condition): Query<C, K, J> {
		const expected: Expected = new Map(Array.from(this.expected, ([name, columns]) => [name, new Map(columns)]));
		return this.#and(compileCondition(this.#scope(), fn(...this.#refs()), "where", expected), expected);
	}
	whereNode(set: ColumnSet, node: unknown): Query<C, K, J> {
		const label = `${this.table.name}: whereNode(${set.name})`;
		checkNode(node, set, label);
		if (this.joined?.set.name === set.name) return this.#and(renamed(node, (name) => partnerName(set.name, name)));
		if (this.table.exposes?.name !== set.name) throw invalid("args", `${label}: the query has no side of that set`);
		return this.#and(node);
	}
	join<S extends Columns>(
		set: ColumnSet<S>,
		match: (row: ColumnRefs<C>) => import("./expression.ts").Match<S>,
	): Query<C, K, S> {
		const label = `${this.table.name}: join(${set.name})`;
		if (this.joined !== undefined) throw invalid("args", `${label}: a query joins one set`);
		if (this.table.exposes?.name === set.name) throw invalid("args", `${label}: the set is the table's own`);
		const own = tableScope(this.table, false);
		const pairs = Object.entries(match(this.table.refs as ColumnRefs<C>) ?? {}).map(([name, ref]) => {
			const column = set.byName.get(name),
				resolved = own.resolve(ref as ColumnRef);
			if (!column || !resolved) throw invalid("args", `${label}: "${name}" is matched to no column`);
			checkPair(set.name, column, resolved.column, label);
			return [name, resolved.name] as const;
		});
		if (pairs.length !== set.key.length)
			throw invalid("args", `${label}: the match covers the whole key (${set.key.join(", ")})`);
		checkMatch(
			{ name: set.name, byName: set.byName, key: set.key, indexes: new Map() },
			pairs.map(([name]) => name),
			label,
		);
		const joined = { set, pairs: set.key.map((name) => pairs.find(([column]) => column === name)!) };
		return new Query(this.table, this.condition, this.#ordered, this.#direction, joined, this.expected);
	}
	orderBy(
		fn: (row: ColumnRefs<C>, partner: ColumnRefs<J>) => ColumnRef<unknown, "str" | "int">,
		direction: "asc" | "desc" = "asc",
	): Query<C, K, J> {
		const reference = fn(...this.#refs());
		const resolved = reference === undefined ? undefined : this.#scope().resolve(reference),
			column = resolved?.column;
		if (!column || column.optional || (column.type !== "str" && column.type !== "int"))
			throw invalid("args", `${this.table.name}: orderBy: expected a non-opt str() or int() column`);
		const name = resolved!.name;
		if (this.#ordered.includes(name)) throw invalid("args", `${this.table.name}: orderBy: "${name}" twice`);
		if (this.#direction !== undefined && direction !== this.#direction)
			throw invalid("args", `${this.table.name}: orderBy: one direction per query`);
		return new Query(this.table, this.condition, [...this.#ordered, name], direction, this.joined, this.expected);
	}
	get order(): Order {
		return {
			columns: [...this.#ordered, ...this.table.key.filter((name) => !this.#ordered.includes(name))],
			direction: this.#direction ?? "asc",
		};
	}
	column(name: string): Column | undefined {
		if (this.joined && name.startsWith(partnerName(this.joined.set.name, "")))
			return this.joined.set.byName.get(name.slice(this.joined.set.name.length + 1));
		return this.table.byName.get(name);
	}
	#and(next: WhereNode, expected = this.expected): Query<C, K, J> {
		return new Query(
			this.table,
			this.condition === undefined ? next : { and: [this.condition, next] },
			this.#ordered,
			this.#direction,
			this.joined,
			expected,
		);
	}
	#scope(): Scope {
		const scope = tableScope(this.table, true);
		return this.joined ? joinedScope(scope, this.joined.set) : scope;
	}
	#refs(): [ColumnRefs<C>, ColumnRefs<J>] {
		return [this.table.refs as ColumnRefs<C>, (this.joined?.set.refs ?? {}) as ColumnRefs<J>];
	}
}
function renamed(node: WhereNode, rename: (column: string) => string): WhereNode {
	if ("and" in node) return { and: node.and.map((child) => renamed(child, rename)) };
	if ("or" in node) return { or: node.or.map((child) => renamed(child, rename)) };
	if ("not" in node) return { not: renamed(node.not, rename) };
	if ("isNull" in node) return { isNull: rename(node.isNull) };
	if ("exists" in node)
		return { exists: [node.exists[0], node.exists[1].map(([inner, outer]) => [inner, rename(outer)]), node.exists[2]] };
	if ("eq" in node) return { eq: [rename(node.eq[0]), node.eq[1]] };
	if ("ne" in node) return { ne: [rename(node.ne[0]), node.ne[1]] };
	if ("lt" in node) return { lt: [rename(node.lt[0]), node.lt[1]] };
	if ("lte" in node) return { lte: [rename(node.lte[0]), node.lte[1]] };
	if ("gt" in node) return { gt: [rename(node.gt[0]), node.gt[1]] };
	if ("gte" in node) return { gte: [rename(node.gte[0]), node.gte[1]] };
	if ("prefix" in node) return { prefix: [rename(node.prefix[0]), node.prefix[1]] };
	return { inArray: [rename(node.inArray[0]), node.inArray[1]] };
}
export function encodeCursor(table: string, order: Order, values: readonly SqliteValue[]): string {
	const bytes = new TextEncoder().encode(
		JSON.stringify({
			t: table,
			o: order.columns,
			d: order.direction,
			v: values,
		}),
	);
	return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}
export function decodeCursor(
	table: TableDefinition,
	sqlName: string,
	order: Order,
	cursor: unknown,
	column: (name: string) => Column | undefined = (name) => table.byName.get(name),
): SqliteValue[] {
	const refuse = (): never => {
		throw invalid("args", `${table.name}: the cursor is not one of this table's order`);
	};
	if (typeof cursor !== "string") return refuse();
	let value: unknown;
	try {
		const bytes = Uint8Array.from(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
		value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		return refuse();
	}
	if (value === null || typeof value !== "object") return refuse();
	const t: unknown = Reflect.get(value, "t"),
		d: unknown = Reflect.get(value, "d"),
		o: unknown = Reflect.get(value, "o"),
		v: unknown = Reflect.get(value, "v");
	if (
		t !== sqlName ||
		d !== order.direction ||
		JSON.stringify(o) !== JSON.stringify(order.columns) ||
		!Array.isArray(v) ||
		v.length !== order.columns.length
	)
		return refuse();
	return order.columns.map((name, index) => {
		const type = column(name)!.type;
		return type === "str"
			? checkScalar("str", v[index], `${table.name}: cursor`)
			: checkScalar("int", v[index], `${table.name}: cursor`);
	});
}
