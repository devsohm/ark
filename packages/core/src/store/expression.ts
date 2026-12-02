import type { TOptional } from "typebox";
import type { JsonValue } from "@ark/core/json";
import type { Address, TSchema } from "../contracts/index.ts";
import { invalid } from "../data/internal.ts";
import {
	columnRecord,
	type Column,
	type Columns,
	type ColumnType,
	type ColumnTypeOf,
	type ValueOf,
} from "./columns.ts";
import type { ColumnSet } from "./column-set.ts";
import { checkScalar, encodeCell, type Scalar } from "./rows.ts";
import type { TableDefinition } from "./table.ts";

export type Comparison = "eq" | "ne" | "lt" | "lte" | "gt" | "gte";
export type Operation = "add" | "sub" | "max" | "min" | "concat" | "coalesce" | "replacePrefix" | "when";
export type WhereNode =
	| { readonly eq: readonly [string, Scalar] }
	| { readonly ne: readonly [string, Scalar] }
	| { readonly lt: readonly [string, Scalar] }
	| { readonly lte: readonly [string, Scalar] }
	| { readonly gt: readonly [string, Scalar] }
	| { readonly gte: readonly [string, Scalar] }
	| { readonly inArray: readonly [string, readonly Scalar[]] }
	| { readonly isNull: string }
	| { readonly prefix: readonly [string, string] }
	| { readonly and: readonly WhereNode[] }
	| { readonly or: readonly WhereNode[] }
	| { readonly not: WhereNode }
	| { readonly exists: ExistsNode };
export type ExistsNode = readonly [string, readonly (readonly [string, string])[], WhereNode | null];
export type ExprNode =
	| Scalar
	| null
	| { readonly col: string }
	| { readonly json: JsonValue }
	| { readonly add: readonly [ExprNode, ExprNode] }
	| { readonly sub: readonly [ExprNode, ExprNode] }
	| { readonly max: readonly [ExprNode, ExprNode] }
	| { readonly min: readonly [ExprNode, ExprNode] }
	| { readonly concat: readonly [ExprNode, ExprNode] }
	| { readonly coalesce: readonly [ExprNode, ExprNode] }
	| { readonly replacePrefix: readonly [ExprNode, string, string] }
	| { readonly when: readonly [WhereNode, ExprNode, ExprNode] };
export type SetNode = { readonly [column: string]: ExprNode };
type ScalarType = Exclude<ColumnType, "json">;
type Operand<T, K extends ColumnType> = T | Expression<T, K>;

export class Expression<T = unknown, K extends ColumnType = ColumnType> {
	declare readonly "~value"?: T;
	declare readonly "~type"?: K;
	readonly op: Operation | "col";
	readonly args: readonly unknown[];
	constructor(op: Operation | "col", args: readonly unknown[]) {
		this.op = op;
		this.args = args;
	}
}
export class ColumnRef<T = unknown, K extends ColumnType = ColumnType> extends Expression<T, K> {
	readonly column: string;
	readonly set: string | undefined;
	constructor(column: string, set?: string) {
		super("col", [column]);
		this.column = column;
		this.set = set;
	}
}
export class Condition {
	readonly op: Comparison | "inArray" | "isNull" | "prefix" | "and" | "or" | "not" | "exists" | "existsNode";
	readonly args: readonly unknown[];
	constructor(op: Condition["op"], args: readonly unknown[]) {
		this.op = op;
		this.args = args;
	}
}
export type SetOf<C extends Columns, K extends readonly string[]> = {
	readonly [P in Exclude<keyof C & string, K[number]>]?: C[P] extends TOptional<TSchema>
		? ValueOf<C[P]> | Expression<ValueOf<C[P]>, ColumnTypeOf<C[P]>> | undefined
		: ValueOf<C[P]> | Expression<ValueOf<C[P]>, ColumnTypeOf<C[P]>>;
};

export function eq<T extends Scalar | Address>(column: ColumnRef<T, ScalarType>, value: T): Condition {
	return new Condition("eq", [column, value]);
}
export function ne<T extends Scalar | Address>(column: ColumnRef<T, ScalarType>, value: T): Condition {
	return new Condition("ne", [column, value]);
}
export function lt<T extends Scalar>(column: ColumnRef<T, ScalarType>, value: T): Condition {
	return new Condition("lt", [column, value]);
}
export function lte<T extends Scalar>(column: ColumnRef<T, ScalarType>, value: T): Condition {
	return new Condition("lte", [column, value]);
}
export function gt<T extends Scalar>(column: ColumnRef<T, ScalarType>, value: T): Condition {
	return new Condition("gt", [column, value]);
}
export function gte<T extends Scalar>(column: ColumnRef<T, ScalarType>, value: T): Condition {
	return new Condition("gte", [column, value]);
}
export function inArray<T extends Scalar | Address>(column: ColumnRef<T, ScalarType>, values: readonly T[]): Condition {
	return new Condition("inArray", [column, values]);
}
export function isNull(column: ColumnRef<unknown, ScalarType>): Condition {
	return new Condition("isNull", [column]);
}
export function prefix(column: ColumnRef<string, "str">, value: string): Condition {
	return new Condition("prefix", [column, value]);
}
export function and(...conditions: Condition[]): Condition {
	return new Condition("and", conditions);
}
export function or(...conditions: Condition[]): Condition {
	return new Condition("or", conditions);
}
export function not(condition: Condition): Condition {
	return new Condition("not", [condition]);
}
export type Match<C extends Columns> = {
	readonly [N in keyof C & string]?: ColumnRef<ValueOf<C[N]>, ColumnTypeOf<C[N]>>;
};
export function exists<C extends Columns>(
	set: ColumnSet<C>,
	match: Match<C>,
	inner?: (row: ColumnSet<C>["refs"]) => Condition,
): Condition {
	return new Condition("exists", [set, match, inner?.(set.refs)]);
}
export function existsNode<C extends Columns>(set: ColumnSet<C>, match: Match<C>, inner: unknown): Condition {
	return new Condition("existsNode", [set, match, inner]);
}
export function add(a: Operand<number, "int">, b: Operand<number, "int">): Expression<number, "int"> {
	return new Expression("add", [a, b]);
}
export function sub(a: Operand<number, "int">, b: Operand<number, "int">): Expression<number, "int"> {
	return new Expression("sub", [a, b]);
}
export function max<K extends "int" | "num">(a: Operand<number, K>, b: Operand<number, K>): Expression<number, K> {
	return new Expression("max", [a, b]);
}
export function min<K extends "int" | "num">(a: Operand<number, K>, b: Operand<number, K>): Expression<number, K> {
	return new Expression("min", [a, b]);
}
export function concat(a: Operand<string, "str">, b: Operand<string, "str">): Expression<string, "str"> {
	return new Expression("concat", [a, b]);
}
export function replacePrefix(value: Operand<string, "str">, from: string, to: string): Expression<string, "str"> {
	return new Expression("replacePrefix", [value, from, to]);
}
export function coalesce<T, K extends ScalarType>(a: Expression<T, K>, b: Operand<T, K>): Expression<T, K> {
	return new Expression("coalesce", [a, b]);
}
export function when<T, K extends ScalarType>(
	condition: Condition,
	a: Operand<T, K>,
	b: Operand<T, K>,
): Expression<T, K> {
	return new Expression("when", [condition, a, b]);
}
export function columnRefs(columns: readonly Column[]): Record<string, ColumnRef> {
	return Object.fromEntries(columns.map((column) => [column.name, new ColumnRef(column.name)]));
}

type Side = { readonly name: string; readonly byName: ReadonlyMap<string, Column> };
export type Resolved = { readonly column: Column; readonly name: string };
export type Scope = {
	readonly name: string;
	readonly exists: boolean;
	resolve(ref: ColumnRef): Resolved | undefined;
};
export type Expected = Map<string, Map<string, Column>>;
export function tableScope(table: Side & { readonly exposes?: ColumnSet | undefined }, exists: boolean): Scope {
	return {
		name: table.name,
		exists,
		resolve(ref) {
			if (ref.set !== undefined && ref.set !== table.exposes?.name) return undefined;
			const column = table.byName.get(ref.column);
			return column === undefined ? undefined : { column, name: column.name };
		},
	};
}
export function setScope(set: Side): Scope {
	return {
		name: set.name,
		exists: true,
		resolve(ref) {
			const column = ref.set === set.name ? set.byName.get(ref.column) : undefined;
			return column === undefined ? undefined : { column, name: column.name };
		},
	};
}
export function partnerName(set: string, column: string): string {
	return `${set}:${column}`;
}
export function joinedScope(own: Scope, set: Side): Scope {
	return {
		name: own.name,
		exists: true,
		resolve(ref) {
			if (ref.set !== set.name) return own.resolve(ref);
			const column = set.byName.get(ref.column);
			return column === undefined ? undefined : { column, name: partnerName(set.name, column.name) };
		},
	};
}
function scalarColumn(scope: Scope, ref: unknown, what: string): Resolved {
	if (!(ref instanceof ColumnRef)) throw invalid("args", `${scope.name}: ${what}: expected a column reference`);
	const found = scope.resolve(ref);
	if (!found) throw invalid("args", `${scope.name}: ${what}: no column "${ref.column}"`);
	if (found.column.type === "json")
		throw invalid("args", `${scope.name}: ${what}: json(...) column "${ref.column}" is not queryable`);
	return found;
}
function operand(column: Column, value: unknown, what: string): Scalar {
	if (value == null)
		throw invalid("args", `${what}: column "${column.name}" compared with ${String(value)}; ask with isNull`);
	return encodeCell(column, value, `${what}: column "${column.name}"`).stored as Scalar;
}
function stringOperand(value: unknown, what: string): string {
	return checkScalar("str", value, what);
}
export function compileWhere(table: TableDefinition, condition: unknown, what: string): WhereNode {
	return compileCondition(tableScope(table, false), condition, what);
}
export function compile(set: ColumnSet, condition: Condition): WhereNode {
	return compileCondition(setScope(set), condition, "compile");
}
export function compileCondition(
	scope: Scope,
	condition: unknown,
	what: string,
	expected: Expected = new Map(),
): WhereNode {
	if (!(condition instanceof Condition)) throw invalid("args", `${scope.name}: ${what}: expected a condition`);
	const { op, args } = condition;
	if (op === "and") return { and: args.map((part) => compileCondition(scope, part, what, expected)) };
	if (op === "or") return { or: args.map((part) => compileCondition(scope, part, what, expected)) };
	if (op === "not") return { not: compileCondition(scope, args[0], what, expected) };
	if (op === "exists" || op === "existsNode") return { exists: compileExists(scope, condition, what, expected) };
	const { column, name } = scalarColumn(scope, args[0], what);
	if (column.type === "str" && column.host !== undefined && op !== "eq" && op !== "ne" && op !== "inArray")
		throw invalid("args", `${scope.name}: ${what}: ${op} on host(...) column "${column.name}" (eq, ne, inArray only)`);
	if (op === "isNull") return { isNull: name };
	if (op === "prefix") {
		if (column.type !== "str") throw invalid("args", `${scope.name}: ${what}: prefix needs a str() column`);
		return { prefix: [name, String(operand(column, args[1], what))] };
	}
	if (op === "inArray") {
		if (!Array.isArray(args[1])) throw invalid("args", `${scope.name}: ${what}: inArray needs an array`);
		return {
			inArray: [name, args[1].map((part: unknown) => operand(column, part, what))],
		};
	}
	const pair: readonly [string, Scalar] = [name, operand(column, args[1], what)];
	switch (op) {
		case "eq":
			return { eq: pair };
		case "ne":
			return { ne: pair };
		case "lt":
			return { lt: pair };
		case "lte":
			return { lte: pair };
		case "gt":
			return { gt: pair };
		case "gte":
			return { gte: pair };
	}
}
function compileExists(scope: Scope, condition: Condition, what: string, expected: Expected): ExistsNode {
	if (!scope.exists) throw invalid("args", `${scope.name}: ${what}: exists is for queries, not for writes`);
	const set = condition.args[0] as ColumnSet,
		match = condition.args[1],
		inner = condition.args[2];
	if (match === null || typeof match !== "object")
		throw invalid("args", `${scope.name}: ${what}: exists needs a match`);
	const pairs = Object.entries(match).map(([name, ref]) => {
		const column = set.byName.get(name),
			own = ref instanceof ColumnRef ? scope.resolve(ref) : undefined;
		if (!column || !own)
			throw invalid("args", `${scope.name}: ${what}: exists(${set.name}): "${name}" is matched to no column`);
		checkPair(set.name, column, own.column, `${scope.name}: ${what}`);
		return [name, own.name] as const;
	});
	checkMatch(
		set,
		pairs.map(([name]) => name),
		`${scope.name}: ${what}`,
	);
	let node: WhereNode | null = null;
	if (condition.op === "existsNode") {
		checkNode(inner, set, `${scope.name}: ${what}: existsNode(${set.name})`);
		node = inner;
	} else if (inner !== undefined) node = compileCondition(setScope(set), inner, what, expected);
	let columns = expected.get(set.name);
	if (!columns) {
		columns = new Map();
		expected.set(set.name, columns);
	}
	for (const name of [...pairs.map(([name]) => name), ...(node === null ? [] : columnsOf(node))])
		columns.set(name, set.byName.get(name)!);
	return [set.name, pairs, node];
}
export function columnsOf(node: WhereNode): string[] {
	if ("and" in node) return node.and.flatMap(columnsOf);
	if ("or" in node) return node.or.flatMap(columnsOf);
	if ("not" in node) return columnsOf(node.not);
	if ("isNull" in node) return [node.isNull];
	if ("exists" in node) return node.exists[1].map(([, name]) => name);
	return [(Object.values(node)[0] as readonly [string, unknown])[0]];
}
export function existsIn(node: WhereNode): ExistsNode[] {
	if ("and" in node) return node.and.flatMap(existsIn);
	if ("or" in node) return node.or.flatMap(existsIn);
	if ("not" in node) return existsIn(node.not);
	return "exists" in node ? [node.exists] : [];
}
export type MatchedSet = Side & {
	readonly key: readonly string[];
	readonly indexes: ReadonlyMap<string, readonly string[]>;
};
export function checkMatch(set: MatchedSet, matched: readonly string[], what: string): void {
	if (
		matched.length &&
		[set.key, ...set.indexes.values()].some(
			(path) => matched.length <= path.length && path.slice(0, matched.length).every((name) => matched.includes(name)),
		)
	)
		return;
	const paths = [
		`key (${set.key.join(", ")})`,
		...Array.from(set.indexes, ([name, columns]) => `${name} (${columns.join(", ")})`),
	];
	throw invalid(
		"args",
		`${what}: ${set.name} is matched by (${matched.join(", ")}), no leading prefix of its ${paths.join(" or ")}`,
	);
}
export function checkPair(set: string, column: Column, outer: Column, what: string): void {
	const a = columnRecord(column),
		b = columnRecord(outer);
	if (a.type === "json" || a.type !== b.type || a.host !== b.host)
		throw invalid("args", `${what}: ${set} column "${column.name}" and the column it is matched to differ in type`);
}
export const NODE_DEPTH = 16;
export function checkNode(node: unknown, side: Side | undefined, what: string, depth = 0): asserts node is WhereNode {
	const refuse = (message: string): never => {
		throw invalid("args", `${what}: ${message}`);
	};
	if (depth > NODE_DEPTH) refuse(`nested deeper than ${NODE_DEPTH}`);
	if (node === null || typeof node !== "object" || Array.isArray(node)) return refuse("a condition node is an object");
	const entries = Object.entries(node);
	if (entries.length !== 1) refuse("a condition node has one kind");
	const [kind, value] = entries[0] as [string, unknown];
	const column = (name: unknown): Column | undefined => {
		if (typeof name !== "string") return refuse("a column is named by a string");
		const found = side?.byName.get(name);
		if (side !== undefined && !found) refuse(`no column "${name}" in ${side.name}`);
		if (found?.type === "json") refuse(`json(...) column "${name}" is not queryable`);
		return found;
	};
	const operand = (of: Column | undefined, value: unknown): void => {
		if (
			typeof value !== "string" &&
			typeof value !== "boolean" &&
			!(typeof value === "number" && Number.isFinite(value))
		)
			refuse("an operand is a string, a number or a boolean");
		if (!of) return;
		checkScalar(of.type as ScalarType, value, what);
		if (of.type === "str" && of.host !== undefined) {
			let valid = false;
			try {
				valid = of.host.key(of.host.address(value as string), "") === value;
			} catch {
				/* An invalid address is an invalid operand. */
			}
			if (!valid) refuse(`"${String(value)}" is no address key of ${of.host.kind.kind} (column "${of.name}")`);
		}
	};
	const ordered = (of: Column | undefined): void => {
		if (of?.type === "str" && of.host !== undefined) refuse(`${kind} on host(...) column "${of.name}"`);
	};
	const pair = (): [unknown, unknown] => {
		if (!Array.isArray(value) || value.length !== 2) return refuse(`${kind} takes [column, operand]`);
		return [value[0], value[1]];
	};
	switch (kind) {
		case "and":
		case "or":
			if (!Array.isArray(value)) return refuse(`${kind} takes an array`);
			for (const child of value) checkNode(child, side, what, depth + 1);
			return;
		case "not":
			return checkNode(value, side, what, depth + 1);
		case "isNull":
			ordered(column(value));
			return;
		case "inArray": {
			const [name, values] = pair(),
				of = column(name);
			if (!Array.isArray(values)) return refuse("inArray takes an array of operands");
			for (const value of values) operand(of, value);
			return;
		}
		case "prefix": {
			const [name, text] = pair(),
				of = column(name);
			ordered(of);
			if (typeof text !== "string" || (of !== undefined && of.type !== "str"))
				refuse("prefix takes a str() column and a string");
			return;
		}
		case "eq":
		case "ne":
		case "lt":
		case "lte":
		case "gt":
		case "gte": {
			const [name, value] = pair(),
				of = column(name);
			if (kind !== "eq" && kind !== "ne") ordered(of);
			operand(of, value);
			return;
		}
		case "exists": {
			if (!Array.isArray(value) || value.length !== 3) return refuse("exists takes [set, pairs, inner]");
			const [set, pairs, inner] = value;
			if (typeof set !== "string" || !Array.isArray(pairs) || !pairs.length)
				return refuse("exists takes a set name and its matched pairs");
			for (const pair of pairs) {
				if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string")
					return refuse("an exists pair is [setColumn, column]");
				column(pair[1]);
			}
			// Inner columns belong to another set and are checked again when that set is bound.
			if (inner !== null) checkNode(inner, undefined, what, depth + 1);
			return;
		}
		default:
			return refuse(`unknown kind "${kind}"`);
	}
}
type Compiled = { readonly node: ExprNode; readonly nullable: boolean };
function compileExpr(table: TableDefinition, value: unknown, type: ScalarType, what: string): Compiled {
	const refuse = (message: string): never => {
		throw invalid("args", `${table.name}: ${what}: ${message}`);
	};
	if (!(value instanceof Expression))
		return value == null
			? { node: null, nullable: true }
			: {
					node: checkScalar(type, value, `${table.name}: ${what}`),
					nullable: false,
				};
	const { op, args } = value;
	if (op === "col") {
		const column = typeof args[0] === "string" ? table.byName.get(args[0]) : undefined;
		if (!column) return refuse(`no column "${String(args[0])}"`);
		if (column.type !== type) return refuse(`column "${column.name}" is ${column.type}, not ${type}`);
		if (column.type === "str" && column.host !== undefined)
			return refuse(`host(...) column "${column.name}" holds addresses`);
		return { node: { col: column.name }, nullable: column.optional };
	}
	if (op === "replacePrefix") {
		if (type !== "str") return refuse(`replacePrefix gives str, the column is ${type}`);
		const subject = compileExpr(table, args[0], type, what);
		return {
			node: {
				replacePrefix: [
					subject.node,
					stringOperand(args[1], `${table.name}: ${what}`),
					stringOperand(args[2], `${table.name}: ${what}`),
				],
			},
			nullable: subject.nullable,
		};
	}
	if (op === "when") {
		const condition = compileWhere(table, args[0], what);
		const left = compileExpr(table, args[1], type, what),
			right = compileExpr(table, args[2], type, what);
		return {
			node: { when: [condition, left.node, right.node] },
			nullable: left.nullable || right.nullable,
		};
	}
	const permitted =
		op === "coalesce" ||
		(op === "concat"
			? type === "str"
			: op === "add" || op === "sub"
				? type === "int"
				: type === "int" || type === "num");
	if (!permitted)
		return refuse(
			`${op} gives ${op === "concat" ? "str" : op === "add" || op === "sub" ? "int" : "int or num"}, the column is ${type}`,
		);
	const left = compileExpr(table, args[0], type, what),
		right = compileExpr(table, args[1], type, what);
	const pair: readonly [ExprNode, ExprNode] = [left.node, right.node];
	const nullable = left.nullable || right.nullable;
	switch (op) {
		case "coalesce":
			return {
				node: { coalesce: pair },
				nullable: left.nullable && right.nullable,
			};
		case "add":
			return { node: { add: pair }, nullable };
		case "sub":
			return { node: { sub: pair }, nullable };
		case "max":
			return { node: { max: pair }, nullable };
		case "min":
			return { node: { min: pair }, nullable };
		case "concat":
			return { node: { concat: pair }, nullable };
	}
}
export function compileSet(table: TableDefinition, set: unknown, what: string): SetNode {
	if (!set || typeof set !== "object" || Array.isArray(set))
		throw invalid("args", `${table.name}: ${what}: expected an object of column values`);
	const entries = Object.entries(set);
	if (!entries.length) throw invalid("args", `${table.name}: ${what}: the set is empty`);
	const result: Record<string, ExprNode> = {};
	for (const [name, value] of entries) {
		const column = table.byName.get(name);
		if (!column) throw invalid("args", `${table.name}: ${what}: no column "${name}"`);
		if (table.key.includes(name))
			throw invalid("args", `${table.name}: ${what}: key column "${name}" cannot change (delete and put)`);
		const location = `${what}: column "${name}"`;
		if (value === undefined) {
			if (!column.optional) throw invalid("args", `${table.name}: ${location} is not opt(...) and cannot be cleared`);
			result[name] = null;
		} else if (value === null && column.type !== "json") {
			throw invalid("args", `${table.name}: ${location}: null is no ${column.type} value (undefined clears)`);
		} else if (value instanceof Expression) {
			if (column.type === "json" || column.host !== undefined)
				throw invalid(
					"args",
					`${table.name}: ${location}: ${column.type === "json" ? "json" : "host"}(...) columns take plain values`,
				);
			const expression = compileExpr(table, value, column.type, location);
			if (expression.nullable && !column.optional)
				throw invalid("args", `${table.name}: ${location}: the expression may be NULL; the column is not opt(...)`);
			result[name] = expression.node;
		} else
			result[name] =
				column.type === "json"
					? {
							json: encodeCell(column, value, `${table.name}: ${location}`).stored,
						}
					: (encodeCell(column, value, `${table.name}: ${location}`).stored as Scalar);
	}
	return result;
}

export function listedValues(node: WhereNode): number {
	const pending = [node];
	let count = 0;
	while (pending.length > 0) {
		const term = pending.pop()!;
		if ("and" in term) {
			term.and.forEach((child) => pending.push(child));
		} else if ("or" in term) {
			term.or.forEach((child) => pending.push(child));
		} else if ("not" in term) pending.push(term.not);
		else if ("inArray" in term) count += term.inArray[1].length;
		else if ("exists" in term && term.exists[2] !== null) pending.push(term.exists[2]);
	}
	return count;
}
