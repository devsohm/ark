import type { SqliteValue } from "@ark/core/sqlite";
import { identity, identityOf, type Read } from "./read.ts";
import type { KeyedChange } from "./skip.ts";
import { quote } from "./sql.ts";
import type { Step } from "./step.ts";

type Group = { readonly columns: readonly string[]; readonly values: Map<unknown, Set<Read>> };
type Table = {
	readonly unindexed: Set<Read>;
	readonly groups: Map<string, Group>;
	readonly kept: Map<unknown, Set<Read>>;
	key: readonly string[] | undefined;
	lookup: string | undefined;
};
type Filing = {
	readonly table: Table;
	readonly group: Group;
	readonly groupKey: string;
	readonly values: readonly unknown[];
	previous: readonly ReadonlySet<unknown>[] | undefined;
};
const empty: ReadonlySet<Read> = new Set();
function add(map: Map<unknown, Set<Read>>, key: unknown, read: Read): void {
	let values = map.get(key);
	if (!values) map.set(key, (values = new Set()));
	values.add(read);
}
function remove(map: Map<unknown, Set<Read>>, key: unknown, read: Read): void {
	const values = map.get(key);
	values?.delete(read);
	if (values?.size === 0) map.delete(key);
}
function contains(sets: readonly ReadonlySet<unknown>[], key: unknown): boolean {
	return sets.some((set) => set.has(key));
}

export class ReadIndex {
	readonly #tables = new Map<string, Table>();
	readonly #filed = new Map<Read, Filing>();
	#table(name: string): Table {
		let table = this.#tables.get(name);
		if (!table)
			this.#tables.set(
				name,
				(table = { unindexed: new Set(), groups: new Map(), kept: new Map(), key: undefined, lookup: undefined }),
			);
		return table;
	}
	add(read: Read): void {
		const plan = read.plan;
		const columns: string[] = [];
		let tuples: SqliteValue[][] = [[]];
		if (read.what.kind === "rows" && plan.uses.filter((use) => use.table === plan.table).length === 1) {
			for (const [name, values] of [...plan.equalities].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
				if (!values.length || tuples.length * values.length > 32) continue;
				columns.push(name);
				tuples = tuples.flatMap((tuple) => values.map((value) => [...tuple, value]));
			}
		}
		for (const use of plan.uses)
			if (!columns.length || use.table !== plan.table) this.#table(use.table).unindexed.add(read);
		if (!columns.length) return;
		const table = this.#table(plan.table),
			groupKey = JSON.stringify(columns);
		table.key = plan.query.table.key;
		let group = table.groups.get(groupKey);
		if (!group) {
			table.groups.set(groupKey, (group = { columns, values: new Map() }));
			table.lookup = undefined;
		}
		const values = [...new Set(tuples.map(identityOf))];
		for (const value of values) add(group.values, value, read);
		this.#filed.set(read, { table, group, groupKey, values, previous: [] });
		read.watchKept(this);
		this.kept(read);
	}
	delete(read: Read): void {
		for (const use of read.plan.uses) this.#tables.get(use.table)?.unindexed.delete(read);
		const filing = this.#filed.get(read);
		if (filing) {
			this.#filed.delete(read);
			read.watchKept(undefined);
			for (const value of filing.values) remove(filing.group.values, value, read);
			for (const keys of filing.previous ?? []) for (const key of keys) remove(filing.table.kept, key, read);
			if (!filing.group.values.size) {
				filing.table.groups.delete(filing.groupKey);
				filing.table.lookup = undefined;
			}
		}
		for (const use of read.plan.uses) {
			const table = this.#tables.get(use.table);
			if (table && !table.unindexed.size && !table.groups.size && !table.kept.size) this.#tables.delete(use.table);
		}
	}
	kept(read: Read): void {
		const filing = this.#filed.get(read);
		if (!filing) return;
		const next = read.kept(),
			before = filing.previous;
		if (next?.length === before?.length && (next ?? []).every((set, index) => set === before![index])) return;
		filing.previous = next;
		if (!next) filing.table.unindexed.add(read);
		else filing.table.unindexed.delete(read);
		for (const keys of before ?? []) {
			if (next?.includes(keys)) continue;
			for (const key of keys) if (!next || !contains(next, key)) remove(filing.table.kept, key, read);
		}
		// Set.add preserves a reader's position when a new result keeps an existing key.
		for (const keys of next ?? [])
			if (!before?.includes(keys)) for (const key of keys) add(filing.table.kept, key, read);
	}
	async candidates(
		name: string,
		changes: readonly KeyedChange[],
		step: Step,
		into: Map<Read, KeyedChange[]>,
	): Promise<ReadonlySet<Read>> {
		const table = this.#tables.get(name);
		if (!table) return empty;
		const key = table.key;
		if (!key || !table.groups.size) return table.unindexed;
		const columns = [...new Set([...table.groups.values()].flatMap((group) => group.columns))];
		const needsRow = columns.some((column) => !key.includes(column));
		if (needsRow && !table.lookup)
			table.lookup = `SELECT ${columns.map(quote).join(", ")} FROM ${quote(name)} WHERE ${key.map((column) => `${quote(column)} = ?`).join(" AND ")}`;
		const rows = new Map<unknown, Readonly<Record<string, SqliteValue>> | undefined>();
		const append = (reads: ReadonlySet<Read> | undefined, change: KeyedChange): void => {
			for (const read of reads ?? empty) {
				const list = into.get(read);
				if (!list) into.set(read, [change]);
				else if (list.at(-1) !== change) list.push(change);
			}
		};
		for (const change of changes) {
			const values = key.map((column) => change.key[column]!);
			const id = identityOf(values);
			append(table.kept.get(id), change);
			if (change.kind === "delete") continue;
			if (!rows.has(id))
				rows.set(id, needsRow ? await step.get<Record<string, SqliteValue>>(table.lookup!, ...values) : change.key);
			const row = rows.get(id);
			if (row)
				for (const group of table.groups.values()) append(group.values.get(identity(group.columns, row)), change);
		}
		return table.unindexed;
	}
}
