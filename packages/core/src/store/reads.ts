import { ReadIndex } from "./read-index.ts";
import type { Context } from "@ark/core/context";
import { coreMetrics } from "../telemetry/instrumentation.ts";
import { existsIn, type WhereNode } from "./expression.ts";
import type { Query } from "./query.ts";
import type { Read, ReadRun } from "./read.ts";
import type { Bindings, Bound } from "./read-plan.ts";
import { skips, type Change, type KeyedChange } from "./skip.ts";
import type { StagedWrite } from "./step.ts";
import type { StoreWrite } from "./writes.ts";

type Retirable = { readonly spec: { readonly owner: object }; close(): void };
type Binding = Bound & { readonly owner: object };
export class Reads implements Bindings {
	readonly index = new ReadIndex();
	readonly #tables = new Map<string, Set<Read>>();
	readonly #sets = new Map<string, Binding>();
	readonly #owners = new Map<object, Set<string>>();
	readonly #held = new Set<string>();
	readonly #watchers = new Map<string, Set<() => void>>();
	readonly #offered = new Map<object, Set<Retirable>>();
	add(read: Read): void {
		this.index.add(read);
		for (const { table } of read.plan.uses) {
			let reads = this.#tables.get(table);
			if (!reads) {
				reads = new Set();
				this.#tables.set(table, reads);
			}
			reads.add(read);
		}
	}
	delete(read: Read): void {
		this.index.delete(read);
		for (const { table } of read.plan.uses) {
			const reads = this.#tables.get(table);
			reads?.delete(read);
			if (reads?.size === 0) this.#tables.delete(table);
		}
	}
	opened(query: Retirable): void {
		const owner = query.spec.owner;
		let offered = this.#offered.get(owner);
		if (!offered) {
			offered = new Set();
			this.#offered.set(owner, offered);
		}
		offered.add(query);
	}
	closed(query: Retirable): void {
		const offered = this.#offered.get(query.spec.owner);
		offered?.delete(query);
		if (offered?.size === 0) this.#offered.delete(query.spec.owner);
	}
	retire(owner: object): void {
		for (const query of [...(this.#offered.get(owner) ?? [])]) query.close();
	}
	on(table: string): ReadonlySet<Read> | undefined {
		return this.#tables.get(table);
	}
	onHostKind(kind: string): Read[] {
		const found = new Set<Read>();
		for (const reads of this.#tables.values())
			for (const read of reads) {
				const query = read.plan.query;
				if (
					query.table.hostColumn?.host.kind.kind === kind ||
					read.plan.uses.some(
						(use) =>
							use.role !== "own" &&
							[...setsOf(query)].some((set) => {
								const bound = this.get(set);
								return bound?.table === use.table && bound.definition.hostColumn?.host.kind.kind === kind;
							}),
					)
				)
					found.add(read);
			}
		return [...found];
	}
	get(set: string): Bound | undefined {
		return this.#sets.get(set);
	}
	bind(set: string, bound: Bound, owner: object): void {
		const old = this.#sets.get(set);
		if (old !== undefined && old.owner !== owner && old.table !== bound.table)
			throw new Error(`column set "${set}" is exposed by tables "${old.table}" and "${bound.table}"`);
		if (old?.table === bound.table && old.definition === bound.definition && old.owner === owner) return;
		if (old) this.#owners.get(old.owner)?.delete(set);
		this.#sets.set(set, { ...bound, owner });
		let names = this.#owners.get(owner);
		if (!names) {
			names = new Set();
			this.#owners.set(owner, names);
		}
		names.add(set);
		this.#changed(set);
	}
	unbind(set: string, owner: object): void {
		if (this.#sets.get(set)?.owner !== owner) return;
		this.#sets.delete(set);
		const names = this.#owners.get(owner);
		names?.delete(set);
		if (names?.size === 0) this.#owners.delete(owner);
		this.#changed(set);
	}
	boundBy(owner: object): string[] {
		return [...(this.#owners.get(owner) ?? [])];
	}
	hold(table: string): void {
		this.#held.add(table);
	}
	ready(table: string): void {
		if (!this.#held.delete(table)) return;
		for (const [name, bound] of this.#sets) if (bound.table === table) this.#changed(name);
	}
	isHeld(table: string): boolean {
		return this.#held.has(table);
	}
	watch(set: string, changed: () => void): () => void {
		let watchers = this.#watchers.get(set);
		if (!watchers) {
			watchers = new Set();
			this.#watchers.set(set, watchers);
		}
		watchers.add(changed);
		return () => {
			const current = this.#watchers.get(set);
			current?.delete(changed);
			if (current?.size === 0) this.#watchers.delete(set);
		};
	}
	#changed(set: string): void {
		for (const changed of [...(this.#watchers.get(set) ?? [])]) changed();
	}
}
export function setsOf(query: Query): ReadonlySet<string> {
	const names = new Set<string>();
	if (query.joined !== undefined) names.add(query.joined.set.name);
	const collect = (node: WhereNode): void => {
		for (const [name, , inner] of existsIn(node)) {
			names.add(name);
			if (inner !== null) collect(inner);
		}
	};
	if (query.condition !== undefined) collect(query.condition);
	return names;
}
const NO_WRITES: readonly StoreWrite[] = [];
export class ReadRefresh {
	readonly write: StagedWrite;
	readonly #runs: { readonly read: Read; readonly run: ReadRun }[] = [];
	constructor(reads: Reads, tables: readonly string[], changes: () => readonly Change[], context: Context) {
		this.write = {
			order: "write",
			apply: async (step) => {
				this.#runs.length = 0;
				// Build change records only if a registered read can use this commit.
				const observed = tables.filter((table) => (reads.on(table)?.size ?? 0) > 0);
				if (!observed.length) return NO_WRITES;
				const written = changes(),
					metrics = coreMetrics(context.telemetry.metrics);
				const chosen = new Map<Read, readonly Change[]>(),
					indexed = new Map<Read, KeyedChange[]>();
				for (const table of observed) {
					const affected = written.filter((change) => change.table === table);
					if (affected.some((change) => change.kind === "bulk")) {
						for (const read of reads.on(table) ?? []) chosen.set(read, written);
					} else {
						const unindexed = await reads.index.candidates(table, affected as KeyedChange[], step, indexed);
						for (const read of unindexed) chosen.set(read, written);
					}
				}
				for (const [read, relevant] of indexed) if (!chosen.has(read)) chosen.set(read, relevant);
				for (const [read, relevant] of chosen) {
					if (read.plan.uses.some((use) => reads.isHeld(use.table))) continue;
					if (await skips(read, relevant, step, context)) {
						metrics.counter("objects.query.skips").add(1);
						continue;
					}
					const run = await read.run(step, context);
					read.ran(step.executor, run);
					this.#runs.push({ read, run });
				}
				return NO_WRITES;
			},
		};
	}
	adopt(): void {
		for (const { read, run } of this.#runs) read.adopt(run);
	}
	committed(): void {}
	discarded(): void {}
}
