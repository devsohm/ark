import { BOUND_LIMIT } from "@ark/core/sqlite";
import { ObjectsError } from "../data/index.ts";
import { invalid } from "../data/internal.ts";
import type { SqliteValue } from "@ark/core/sqlite";
import { indexPath, sameColumn } from "./column-set.ts";
import type { Column } from "./columns.ts";
import {
	checkMatch,
	checkNode,
	checkPair,
	columnsOf,
	existsIn,
	partnerName,
	type ExistsNode,
	type WhereNode,
} from "./expression.ts";
import type { Query } from "./query.ts";
import { toSqlite, versionColumn, type Scalar } from "./rows.ts";
import { encodeList, quote, whereSql, type ConditionSql, type Order, type Statement } from "./sql.ts";
import type { TableDefinition } from "./table.ts";

export type Bound = { readonly table: string; readonly definition: TableDefinition };
export type Bindings = { get(set: string): Bound | undefined };
export type Projection = { readonly reads?: readonly string[]; readonly partnerReads?: readonly string[] };
export type Position = readonly SqliteValue[];
export type Range = { readonly after?: Position; readonly through?: Position; readonly limit: number };
export type StoredRead = { readonly [column: string]: SqliteValue };
export type Use = {
	readonly role: "own" | "joined" | "exists";
	readonly table: string;
	readonly depends: ReadonlySet<string>;
	readonly enters: ReadonlySet<string>;
	readonly pairedBy: readonly string[];
	readonly pairs: readonly string[] | undefined;
	readonly keyed: boolean;
	readonly stable: boolean;
};

type PlanTemplate = {
	readonly key: string;
	readonly uses: readonly Use[];
	readonly order: Order;
	readonly texts: Map<string, string>;
};
export type ShapeSlot = { last: WeakRef<PlanTemplate> | undefined };
type ListedOrder = {
	readonly at: number;
	readonly values: readonly SqliteValue[];
	readonly lists: readonly string[];
	readonly rest: string | undefined;
	readonly params: readonly SqliteValue[];
};
export class ReadPlan {
	readonly equalities: readonly (readonly [string, readonly SqliteValue[]])[];
	readonly #template: PlanTemplate;
	readonly query: Query;
	readonly table: string;
	readonly order: Order;
	readonly uses: readonly Use[];
	readonly #bindings: Bindings;
	readonly #select: string;
	readonly #from: string;
	readonly #where: string | undefined;
	readonly #fixed: ReadonlyMap<string, readonly SqliteValue[]>;
	readonly #listed: ListedOrder | undefined;
	readonly #params: SqliteValue[] = [];
	readonly #texts: Map<string, string>;
	constructor(
		query: Query,
		table: string,
		projection: Projection,
		shape: "rows" | "count",
		bindings: Bindings,
		slot?: ShapeSlot,
	) {
		this.query = query;
		this.table = table;
		this.order = query.order;
		this.#bindings = bindings;
		const equal = new Map<string, readonly SqliteValue[]>();
		const equalNodes = new Map<string, WhereNode>();
		const collect = (node: WhereNode): void => {
			if ("and" in node) {
				for (const part of node.and) collect(part);
				return;
			}
			const term = "eq" in node ? ([node.eq[0], [node.eq[1]]] as const) : "inArray" in node ? node.inArray : undefined;
			if (!term || this.#partner(term[0]) || equal.has(term[0])) return;
			equal.set(
				term[0],
				term[1].map((value) => toSqlite(typeof value === "string" ? value.toWellFormed() : value)),
			);
			equalNodes.set(term[0], node);
		};
		if (query.condition) collect(query.condition);
		this.equalities = [...equal];
		this.#fixed = equal;
		const joined = query.joined,
			partner = joined ? binding(bindings, joined.set.name) : undefined;
		if (joined && partner) {
			const key = exposed(partner, joined.set.name).key,
				matched = joined.pairs.map(([name]) => name);
			if (key.length !== matched.length || !key.every((name) => matched.includes(name)))
				throw invalid(
					"args",
					`column set "${joined.set.name}" is joined by (${matched.join(", ")}), its key is (${key.join(", ")}): not what this read was written for`,
				);
		}
		for (const [set, columns] of query.expected) {
			const actual = exposed(binding(bindings, set), set);
			for (const [name, column] of columns) checkColumn(column, actual.byName.get(name), set, name);
		}
		const rows = shape === "rows";
		const reads = rows ? (projection.reads ?? query.table.columns.map((column) => column.name)) : [];
		const partnerReads = rows ? (projection.partnerReads ?? [...(joined?.set.byName.keys() ?? [])]) : [];
		const used = [...(query.condition ? columnsOf(query.condition) : []), ...(rows ? this.order.columns : [])];
		const enters = new Set([
			...used.filter((name) => !this.#partner(name)),
			...(joined?.pairs.map(([, name]) => name) ?? []),
		]);
		const own: Use = {
			role: "own",
			table,
			enters,
			depends: new Set([...enters, ...reads]),
			pairedBy: query.table.key,
			pairs: query.table.key,
			keyed: true,
			stable: true,
		};
		const uses: Use[] = [own],
			fixed = query.condition ? fixedBy(query.condition) : new Set<string>();
		if (joined && partner) {
			const enters = new Set(used.filter((name) => this.#partner(name)).map((name) => this.#strip(name)));
			const depends = new Set([...enters, ...partnerReads, ...joined.set.key]);
			const actual = exposed(partner, joined.set.name);
			for (const name of depends)
				checkColumn(joined.set.byName.get(name), actual.byName.get(name), joined.set.name, name);
			const pairs = joined.pairs.map(([, name]) => name);
			uses.push({
				role: "joined",
				table: partner.table,
				enters,
				depends,
				pairedBy: joined.set.key,
				pairs,
				keyed: keyedBy(query.table, fixed, pairs),
				stable: true,
			});
		}
		const tested = query.condition
			? existsUses(query.condition, (name) => query.column(name), bindings, `${query.table.name}: exists`)
			: [];
		for (const use of tested) {
			const mapped = use.pairs?.map((name) =>
				this.#partner(name) ? joined!.pairs.find(([key]) => key === this.#strip(name))?.[1] : name,
			);
			const pairs = mapped?.every((name): name is string => name !== undefined) ? mapped : undefined;
			uses.push({ ...use, pairs, keyed: pairs !== undefined && keyedBy(query.table, fixed, pairs) });
		}
		this.uses = uses;
		const selected = new Set([
			...reads,
			...query.table.key,
			...(rows ? this.order.columns.filter((name) => !this.#partner(name)) : []),
		]);
		for (const use of uses) for (const name of use.pairs ?? []) selected.add(name);
		const versions = reads.filter((name) => query.table.byName.get(name)?.type === "json").map(versionColumn);
		const partnerSelected = new Set([
			...partnerReads,
			...(rows ? this.order.columns.filter((name) => this.#partner(name)).map((name) => this.#strip(name)) : []),
		]);
		this.#select = [
			...Array.from([...selected, ...versions], (name) => `t.${quote(name)} AS ${quote(name)}`),
			...Array.from(partnerSelected, (name) => `p.${quote(name)} AS ${quote(partnerName(joined!.set.name, name))}`),
		].join(", ");
		this.#from = `${quote(table)} AS t`;
		if (joined && partner) {
			const on = joined.pairs.map(([key, name]) => `p.${quote(key)} = t.${quote(name)}`).join(" AND ");
			// Keep the owning table as the outer loop so joined reads retain their bounded lookup plan.
			this.#from += ` CROSS JOIN ${quote(partner.table)} AS p ON ${on}`;
		}
		const encoded = new Map<readonly Scalar[], string>();
		const encode = (values: readonly Scalar[]): string => {
			let json = encoded.get(values);
			if (json === undefined) {
				json = encodeList(values);
				encoded.set(values, json);
			}
			return json;
		};
		const render = (node: WhereNode, params: SqliteValue[], list: ConditionSql["list"]): string =>
			whereSql(node, params, {
				column: (name) => this.#column(name),
				list,
				exists: (node, into) => this.#exists(node, into, (name) => this.#column(name), 0, list),
			});
		this.#where =
			query.condition === undefined
				? undefined
				: render(query.condition, this.#params, (column, values, into) => {
						into.push(encode(values));
						return `${column} IN (SELECT value FROM json_each(?))`;
					});
		const at = this.order.columns.findIndex((name) => equal.get(name)?.length !== 1);
		const lead = at < 0 ? undefined : equalNodes.get(this.order.columns[at]!);
		if (lead && "inArray" in lead && lead.inArray[1].length > 1) {
			const lists = [encode(lead.inArray[1])];
			const rest = without(query.condition!, lead);
			const params: SqliteValue[] = [];
			const text =
				rest === undefined
					? undefined
					: render(rest, params, (column, values) => {
							const name = `keys${lists.length}`;
							lists.push(encode(values));
							return `${column} IN (SELECT value FROM ${name})`;
						});
			this.#listed = { at, values: equal.get(this.order.columns[at]!)!, lists, rest: text, params };
		}
		const key = JSON.stringify([
			shape,
			table,
			this.order,
			this.#select,
			this.#from,
			this.#where,
			this.#listed && [this.#listed.at, this.#listed.lists.length, this.#listed.rest],
			this.uses.map((use) => [
				use.role,
				use.table,
				[...use.enters],
				[...use.depends],
				use.pairedBy,
				use.pairs,
				use.keyed,
				use.stable,
			]),
		]);
		const previous = slot?.last?.deref();
		this.#template = previous?.key === key ? previous : { key, order: this.order, uses: this.uses, texts: new Map() };
		this.uses = this.#template.uses;
		this.order = this.#template.order;
		this.#texts = this.#template.texts;
		if (slot && previous !== this.#template) slot.last = new WeakRef(this.#template);
	}
	select(range: Range): Statement {
		const after = this.#kept(range.after),
			through = this.#kept(range.through);
		const listed = this.#listedSelect(range, after, through);
		if (listed !== undefined) return listed;
		const direction = this.order.direction === "asc" ? "ASC" : "DESC";
		const sql = this.#text(
			"select",
			after,
			through,
			[],
			(filter) =>
				`SELECT ${this.#select} FROM ${this.#from}${filter} ORDER BY ${this.order.columns.map((name) => `${this.#column(name)} ${direction}`).join(", ")} ${BOUND_LIMIT}`,
		);
		return { sql, params: [...this.#bound(range, after, through), range.limit] };
	}
	count(): Statement {
		const range = { limit: 0 };
		return {
			sql: this.#text(
				"count",
				undefined,
				undefined,
				[],
				(filter) => `SELECT count(*) AS count FROM ${this.#from}${filter}`,
			),
			params: this.#bound(range, undefined, undefined),
		};
	}
	probe(range: Range, columns: readonly string[], values: readonly SqliteValue[]): Statement {
		const after = this.#kept(range.after),
			through = this.#kept(range.through);
		const sql = this.#text("probe", after, through, columns, (filter) => {
			const limited = columns.map((name) => `t.${quote(name)} = ?`).join(" AND ");
			return `SELECT 1 AS found FROM ${this.#from}${filter}${filter ? " AND " : " WHERE "}${limited} LIMIT 1`;
		});
		return { sql, params: [...this.#bound(range, after, through), ...values] };
	}
	#partner(name: string): boolean {
		return this.query.joined !== undefined && name.startsWith(partnerName(this.query.joined.set.name, ""));
	}
	#strip(name: string): string {
		return name.slice(this.query.joined!.set.name.length + 1);
	}
	#column(name: string): string {
		return this.#partner(name) ? `p.${quote(this.#strip(name))}` : `t.${quote(name)}`;
	}
	#kept(position: Position | undefined): number[] | undefined {
		return position?.flatMap((value, at) => {
			const fixed = this.#fixed.get(this.order.columns[at]!);
			return fixed?.length === 1 && fixed[0] === value ? [] : [at];
		});
	}
	#text(
		kind: string,
		after: readonly number[] | undefined,
		through: readonly number[] | undefined,
		columns: readonly string[],
		render: (filter: string) => string,
	): string {
		const key = JSON.stringify([kind, after, through, columns]);
		let text = this.#texts.get(key);
		if (text !== undefined) return text;
		const conditions: string[] = [];
		const ascending = this.order.direction === "asc";
		// Cursor ranges must precede filter ranges so SQLite seeks past earlier pages.
		for (const [position, operator] of [
			[after, ascending ? ">" : "<"],
			[through, ascending ? "<=" : ">="],
		] as const)
			if (position !== undefined)
				conditions.push(
					position.length
						? `(${position.map((at) => this.#column(this.order.columns[at]!)).join(", ")}) ${operator} (${position.map(() => "?").join(", ")})`
						: position === after
							? "0"
							: "1",
				);
		if (this.#where !== undefined) conditions.push(this.#where);
		text = render(conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "");
		this.#texts.set(key, text);
		return text;
	}
	#bound(range: Range, after: readonly number[] | undefined, through: readonly number[] | undefined): SqliteValue[] {
		return [
			...(after?.map((at) => range.after![at]!) ?? []),
			...(through?.map((at) => range.through![at]!) ?? []),
			...this.#params,
		];
	}
	#listedSelect(
		range: Range,
		after: readonly number[] | undefined,
		through: readonly number[] | undefined,
	): Statement | undefined {
		const listed = this.#listed;
		if (!listed) return;
		const { at } = listed;
		const hasThrough = through !== undefined && through.length > 0;
		if (
			(after === undefined && !hasThrough) ||
			(after !== undefined && after[0] !== at) ||
			(hasThrough && through[0] !== at)
		)
			return;
		const valueAt = (position: Position): SqliteValue => {
			const value = position[at]!;
			return typeof value === "string" ? value.toWellFormed() : value;
		};
		const start = range.after === undefined ? undefined : valueAt(range.after);
		const end = hasThrough ? valueAt(range.through!) : undefined;
		const ascending = this.order.direction === "asc";
		const parts: { where: string[]; params: SqliteValue[] }[] = [];
		const column = this.#column(this.order.columns[at]!);
		const tail = (
			part: (typeof parts)[number],
			position: Position,
			kept: readonly number[],
			operator: string,
		): void => {
			const indices = kept.filter((index) => index > at);
			if (indices.length) {
				part.where.push(
					`(${indices.map((index) => this.#column(this.order.columns[index]!)).join(", ")}) ${operator} (${indices.map(() => "?").join(", ")})`,
				);
				part.params.push(...indices.map((index) => position[index]!));
			}
		};
		// A boundary key and the keys between the boundaries are disjoint, so each arm can seek independently.
		if (after !== undefined && after.some((index) => index > at) && listed.values.includes(start!)) {
			const part = { where: [`${column} = ?`], params: [start!] };
			tail(part, range.after!, after, ascending ? ">" : "<");
			if (hasThrough) {
				if (start === end) tail(part, range.through!, through, ascending ? "<=" : ">=");
				else {
					part.where.push(`${column} ${ascending ? "<" : ">"} ?`);
					part.params.push(end!);
				}
			}
			parts.push(part);
		}
		if (start === undefined || end === undefined || start !== end) {
			const narrowed: string[] = [],
				params: SqliteValue[] = [];
			if (after !== undefined) {
				narrowed.push(`value ${ascending ? ">" : "<"} ?`);
				params.push(start!);
			}
			if (hasThrough) {
				narrowed.push(`value ${ascending ? "<" : ">"} ?`);
				params.push(end!);
			}
			parts.push({ where: [`${column} IN (SELECT value FROM keys0 WHERE ${narrowed.join(" AND ")})`], params });
		}
		if (hasThrough && start !== end && listed.values.includes(end!)) {
			const part = { where: [`${column} = ?`], params: [end!] };
			tail(part, range.through!, through, ascending ? "<=" : ">=");
			if (after !== undefined) {
				part.where.push(`${column} ${ascending ? ">" : "<"} ?`);
				part.params.push(start!);
			}
			parts.push(part);
		}
		if (!parts.length) return;
		const key = JSON.stringify(["listed", parts.map((part) => part.where)]);
		let sql = this.#texts.get(key);
		if (sql === undefined) {
			const ctes = listed.lists.map(
				(_, index) => `keys${index}(value) AS MATERIALIZED (SELECT value FROM json_each(?))`,
			);
			const selects = parts.map(
				(part) =>
					`SELECT ${this.#select} FROM ${this.#from} WHERE ${part.where.join(" AND ")}${listed.rest === undefined ? "" : ` AND ${listed.rest}`}`,
			);
			const order = this.order.columns.map((name) => `${quote(name)} ${ascending ? "ASC" : "DESC"}`).join(", ");
			sql = `WITH ${ctes.join(", ")} SELECT * FROM (${selects.join(" UNION ALL ")}) ORDER BY ${order} ${BOUND_LIMIT}`;
			this.#texts.set(key, sql);
		}
		return {
			sql,
			params: [...listed.lists, ...parts.flatMap((part) => [...part.params, ...listed.params]), range.limit],
		};
	}
	#exists(
		node: ExistsNode,
		params: SqliteValue[],
		outer: (name: string) => string,
		depth: number,
		list?: ConditionSql["list"],
	): string {
		const [set, pairs, inner] = node,
			alias = `e${depth}`;
		const column = (name: string): string => `${alias}.${quote(name)}`;
		const matches = pairs.map(([name, name2]) => `${column(name)} = ${outer(name2)}`);
		const render: ConditionSql = {
			column,
			list,
			exists: (child, into) => this.#exists(child, into, column, depth + 1, list),
		};
		if (inner !== null) matches.push(whereSql(inner, params, render));
		return `EXISTS (SELECT 1 FROM ${quote(binding(this.#bindings, set).table)} AS ${alias} WHERE ${matches.join(" AND ")})`;
	}
}

function without(node: WhereNode, removed: WhereNode): WhereNode | undefined {
	if (node === removed) return;
	if (!("and" in node)) return node;
	const children = node.and.flatMap((child) => {
		const kept = without(child, removed);
		return kept === undefined ? [] : [kept];
	});
	return children.length ? { and: children } : undefined;
}
function binding(bindings: Bindings, name: string): Bound {
	const found = bindings.get(name);
	if (found) return found;
	throw new ObjectsError({ code: "unavailable", message: `column set "${name}" is not served` });
}
function exposed(bound: Bound, name: string): NonNullable<TableDefinition["exposes"]> {
	if (bound.definition.exposes?.name === name) return bound.definition.exposes;
	throw new ObjectsError({ code: "unavailable", message: `column set "${name}" is not served` });
}
function checkColumn(expected: Column | undefined, actual: Column | undefined, set: string, name: string): void {
	if (!expected || !actual || !sameColumn(expected, actual))
		throw invalid("args", `column "${name}" of column set "${set}" is not what this read was written for`);
}
function existsUses(
	condition: WhereNode,
	columnOf: (name: string) => Column | undefined,
	bindings: Bindings,
	label: string,
): Use[] {
	return existsIn(condition).flatMap(([name, pairs, inner]) => {
		const bound = binding(bindings, name),
			set = exposed(bound, name),
			pairedBy = pairs.map(([name]) => name);
		checkMatch(set, pairedBy, `${label}(${name})`);
		for (const [key, enclosing] of pairs) {
			const column = set.byName.get(key),
				own = columnOf(enclosing);
			if (!column || !own)
				throw invalid("args", `${label}(${name}): no column "${column === undefined ? key : enclosing}"`);
			checkPair(name, column, own, `${label}(${name})`);
		}
		if (inner !== null) checkNode(inner, set, `${label}(${name})`);
		const depends = new Set([...pairedBy, ...(inner === null ? [] : columnsOf(inner))]);
		const own: Use = {
			role: "exists",
			table: bound.table,
			depends,
			enters: depends,
			pairedBy,
			pairs: pairs.map(([, name]) => name),
			keyed: false,
			stable: pairedBy.every((name) => bound.definition.key.includes(name)),
		};
		const nested = inner === null ? [] : existsUses(inner, (column) => set.byName.get(column), bindings, label);
		return [own, ...nested.map((use) => ({ ...use, pairs: undefined }))];
	});
}
function fixedBy(node: WhereNode): Set<string> {
	if ("and" in node) return new Set(node.and.flatMap((child) => [...fixedBy(child)]));
	return new Set("eq" in node ? [node.eq[0]] : "inArray" in node ? [node.inArray[0]] : []);
}
function keyedBy(table: TableDefinition, fixed: ReadonlySet<string>, columns: readonly string[]): boolean {
	return [table.key, ...Array.from(table.indexes.values(), (index) => indexPath(index, table.key))].some((path) => {
		let covered = 0;
		for (const name of path) {
			if (columns.includes(name)) covered++;
			else if (!fixed.has(name)) break;
			if (covered === columns.length) return true;
		}
		return false;
	});
}
