import { checkName } from "../contracts/names.ts";
import {
	columnRecord,
	describeColumns,
	type Column,
	type Columns,
	type OrderColumn,
	type IndexColumn,
} from "./columns.ts";
import { ColumnRef } from "./expression.ts";
import type { ColumnRefs } from "./query.ts";
import { orderColumns, indexColumns } from "./table.ts";

export type ColumnSetOptions<C extends Columns, K extends readonly OrderColumn<C>[]> = {
	readonly columns: C;
	readonly key: K;
	readonly indexes?: { readonly [name: string]: readonly IndexColumn<C>[] };
};
export function defineColumns<C extends Columns, const K extends readonly OrderColumn<C>[]>(
	name: string,
	options: ColumnSetOptions<C, K>,
): ColumnSet<C, K> {
	return new ColumnSet(name, options);
}
export class ColumnSet<C extends Columns = Columns, K extends readonly string[] = readonly string[]> {
	readonly name: string;
	readonly columns: C;
	readonly byName: ReadonlyMap<string, Column>;
	readonly key: readonly string[];
	readonly indexes: ReadonlyMap<string, readonly string[]>;
	readonly refs: ColumnRefs<C>;
	declare readonly "~key"?: K;
	constructor(name: string, options: ColumnSetOptions<C, K & readonly OrderColumn<C>[]>) {
		checkName(name, "column set");
		// Expose the same computed declaration that validation inspects.
		const columns = options.columns;
		const key = options.key;
		const indexes = options.indexes ?? {};
		const described = describeColumns(columns, name);
		for (const column of described)
			if (column.type === "json") throw new Error(`${name}: column "${column.name}": json(...) is not in a column set`);
		this.name = name;
		this.columns = columns;
		this.byName = new Map(described.map((column) => [column.name, column]));
		this.key = orderColumns(this.byName, key, `${name}: the key`);
		if (!this.key.length) throw new Error(`${name}: the key has no column`);
		this.indexes = new Map(
			Object.entries(indexes).map(([index, columns]) => [
				index,
				indexColumns(this.byName, columns, `${name}: index "${index}"`),
			]),
		);
		this.refs = Object.fromEntries(
			described.map((column) => [column.name, new ColumnRef(column.name, name)]),
		) as ColumnRefs<C>;
	}
}
type ExposingTable = {
	readonly name: string;
	readonly byName: ReadonlyMap<string, Column>;
	readonly key: readonly string[];
	readonly indexes: ReadonlyMap<string, readonly string[]>;
};
export function checkExposes(table: ExposingTable, set: ColumnSet): void {
	const label = `${table.name}: exposes "${set.name}"`;
	for (const [name, column] of set.byName) {
		const own = table.byName.get(name);
		if (!own) throw new Error(`${label}: the table has no column "${name}"`);
		if (!sameColumn(own, column)) throw new Error(`${label}: column "${name}" is declared differently in the table`);
	}
	if (JSON.stringify(table.key) !== JSON.stringify(set.key)) throw new Error(`${label}: the keys differ`);
	const paths = [table.key, ...Array.from(table.indexes.values(), (columns) => indexPath(columns, table.key))];
	for (const [name, columns] of set.indexes)
		if (!paths.some((path) => columns.every((column, position) => path[position] === column)))
			throw new Error(`${label}: index "${name}" is no leading prefix of the key or of an index of the table`);
}
export function checkExposedOnce(
	definition: { readonly name: string; readonly exposes?: ColumnSet | undefined },
	declared: Iterable<{ readonly name: string; readonly exposes?: ColumnSet | undefined }>,
	label: string,
): void {
	const name = definition.exposes?.name;
	if (name === undefined) return;
	for (const other of declared)
		if (other.exposes?.name === name)
			throw new Error(`${label}: column set "${name}" is exposed by tables "${other.name}" and "${definition.name}"`);
}
export function sameColumn(a: Column, b: Column): boolean {
	const left = columnRecord(a),
		right = columnRecord(b);
	return left.type === right.type && left.optional === right.optional && left.host === right.host;
}
export function indexPath(columns: readonly string[], key: readonly string[]): readonly string[] {
	return [...columns, ...key.filter((name) => !columns.includes(name))];
}
