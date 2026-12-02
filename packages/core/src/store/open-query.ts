import type { Context } from "@ark/core/context";
import type { Batch } from "../state/internal.ts";
import type { Query } from "./query.ts";
import { Read, type ReadKind, type ReadRun, type ReadSink } from "./read.ts";
import { ReadPlan, type Projection, type Range, type ShapeSlot, type StoredRead } from "./read-plan.ts";
import { setsOf } from "./reads.ts";
import type { ObjectsStore } from "./store.ts";

export type QuerySpec = {
	readonly query: Query;
	readonly table: string;
	readonly projection: Projection;
	readonly owner: object;
	readonly shapes?: ShapeSlot;
};
export type ReadSite = { readonly store: ObjectsStore; readonly batch: Batch };
type Compiled =
	| { readonly kind: "compiled"; readonly plan: ReadPlan }
	| { readonly kind: "failed"; readonly error: unknown };
export interface QueryOwner {
	rebound(): void;
	closed?(): void;
}
export class OpenQuery {
	readonly spec: QuerySpec;
	readonly site: ReadSite;
	readonly context: Context;
	readonly #shape: "rows" | "count";
	readonly #owner: QueryOwner;
	readonly #reads = new Set<OpenRead>();
	#watches: (() => void)[] | undefined;
	#compiled: Compiled;
	constructor(site: ReadSite, spec: QuerySpec, shape: "rows" | "count", owner: QueryOwner, context: Context) {
		this.site = site;
		this.spec = spec;
		this.context = context;
		this.#shape = shape;
		this.#owner = owner;
		this.#watches = Array.from(setsOf(spec.query), (set) => site.store.reads.watch(set, () => this.#recompile()));
		site.store.reads.opened(this);
		this.#compiled = this.#compile();
	}
	get compiled(): Compiled {
		return this.#compiled;
	}
	get closed(): boolean {
		return this.#watches === undefined;
	}
	read(what: ReadKind, sink: ReadSink): OpenRead {
		const read = new OpenRead(this, what, sink);
		if (!this.closed) this.#reads.add(read);
		return read;
	}
	readKnown(range: Range, rows: readonly StoredRead[], sink: ReadSink): OpenRead {
		const read = this.read({ kind: "rows", range }, sink);
		read.know(rows);
		return read;
	}
	forget(read: OpenRead): void {
		this.#reads.delete(read);
	}
	close(): void {
		if (!this.#watches) return;
		for (const release of this.#watches) release();
		this.#watches = undefined;
		this.site.store.reads.closed(this);
		for (const read of [...this.#reads]) read.close();
		this.#owner.closed?.();
	}
	#compile(): Compiled {
		try {
			return {
				kind: "compiled",
				plan: new ReadPlan(
					this.spec.query,
					this.spec.table,
					this.spec.projection,
					this.#shape,
					this.site.store.reads,
					this.spec.shapes,
				),
			};
		} catch (error) {
			return { kind: "failed", error };
		}
	}
	#recompile(): void {
		if (this.closed) return;
		this.#compiled = this.#compile();
		for (const read of [...this.#reads]) read.register();
		this.#owner.rebound();
	}
}

export class OpenRead {
	readonly what: ReadKind;
	readonly #query: OpenQuery;
	readonly #sink: ReadSink;
	#read: Read | undefined;
	#closed: boolean;
	#generation = 0;
	#registration = 0;
	constructor(query: OpenQuery, what: ReadKind, sink: ReadSink) {
		this.#query = query;
		this.what = what;
		this.#sink = sink;
		this.#closed = query.closed;
		this.register();
	}
	get read(): Read | undefined {
		return this.#read;
	}
	register(): void {
		const index = this.#query.site.store.reads;
		if (this.#read) index.delete(this.#read);
		this.#read = undefined;
		this.#generation++;
		if (this.#closed) return;
		const registration = ++this.#registration,
			compiled = this.#query.compiled;
		if (compiled.kind === "failed") return;
		this.#read = new Read(compiled.plan, this.what, this, registration);
		index.add(this.#read);
	}
	adopt(run: ReadRun, read: Read): void {
		if (read.registration !== this.#registration) return;
		this.#generation++;
		this.#sink.adopt(run);
	}

	know(rows: readonly StoredRead[]): void {
		this.#read?.know(rows);
	}
	forget(): void {
		this.#read?.forget();
	}
	async load(context = this.#query.context): Promise<ReadRun | undefined> {
		if (this.#closed) return undefined;
		const { site, compiled } = this.#query;
		if (compiled.kind === "failed") {
			const run: ReadRun = { kind: "failed", error: compiled.error };
			site.batch.within(() => this.#sink.adopt(run), context);
			return run;
		}
		const read = this.#read!;
		if (read.plan.uses.some((use) => site.store.reads.isHeld(use.table))) return undefined;
		const generation = this.#generation;
		const run = await site.store
			.read((executor) => read.fetch(executor, context), context)
			.catch((error: unknown): ReadRun => ({ kind: "failed", error }));
		if (generation !== this.#generation) return undefined;
		site.batch.within(() => read.adopt(run), context);
		return run;
	}
	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#generation++;
		if (this.#read) this.#query.site.store.reads.delete(this.#read);
		this.#read = undefined;
		this.#query.forget(this);
	}
}
