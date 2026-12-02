import { BACKGROUND_CONTEXT, withAbortSignal, withTelemetry, type Context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import { countingOnly } from "../telemetry/instrumentation.ts";
import { DecodedRows } from "./decoded-rows.ts";
import { OpenQuery, type OpenRead, type QuerySpec, type ReadSite } from "./open-query.ts";
import type { ReadRun } from "./read.ts";
import type { Range, StoredRead } from "./read-plan.ts";

export type Sharing = { readonly shared: SharedReads; readonly args: string };
export type LiveTarget = {
	readonly spec: QuerySpec;
	readonly sharing?: Sharing;
	decode(stored: StoredRead, context: Context): JsonValue;
};
export type LiveShape =
	| { readonly kind: "rows"; readonly range: Range; present(rows: JsonValue[], more: boolean): JsonValue }
	| { readonly kind: "count" };
export type ReadOutcome =
	| { readonly kind: "value"; readonly value: JsonValue }
	| { readonly kind: "failed"; readonly error: unknown };
export interface ReadSubscriber {
	adopted(read: SharedRead, outcome: ReadOutcome): void;
}

export class SharedReads {
	readonly #open = new Map<string, SharedRead>();
	of(key: string, site: ReadSite, shape: LiveShape, target: LiveTarget, context: Context): SharedRead {
		let read = this.#open.get(key);
		if (!read) {
			// The first reader can go away while others remain. Keep only storage and metrics from its context.
			const metrics = context.telemetry.metrics;
			const ownContext = metrics ? withTelemetry(countingOnly(metrics), BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
			read = new SharedRead({ store: site.store, batch: site.batch }, ownContext, shape, target, key);
			this.#open.set(key, read);
		}
		return read;
	}
	closed(key: string): void {
		this.#open.delete(key);
	}
}
export function sharedRead(site: ReadSite, shape: LiveShape, target: LiveTarget, context: Context): SharedRead {
	const sharing = target.sharing;
	if (!sharing) return new SharedRead(site, context, shape, target, "");
	const key = JSON.stringify([shape.kind, shape.kind === "rows" ? shape.range.limit : null, sharing.args]);
	return sharing.shared.of(key, site, shape, target, context);
}

export class SharedRead {
	readonly query: OpenQuery;
	readonly #target: LiveTarget;
	readonly #shape: LiveShape;
	readonly #key: string;
	readonly #read: OpenRead;
	readonly #rows: DecodedRows | undefined;
	readonly #listeners = new Set<ReadSubscriber>();
	#ready: PromiseWithResolvers<void> | undefined = Promise.withResolvers<void>();
	#latest: ReadOutcome | undefined;
	#loading: AbortController | undefined;
	#started = false;
	constructor(site: ReadSite, context: Context, shape: LiveShape, target: LiveTarget, key: string) {
		this.#target = target;
		this.#shape = shape;
		this.#key = key;
		this.#rows = shape.kind === "rows" ? new DecodedRows("values") : undefined;
		this.query = new OpenQuery(site, target.spec, shape.kind, this, context);
		this.#read = this.query.read(shape, this);
	}
	subscribe(listener: ReadSubscriber, context: Context): Promise<void> {
		const fresh = !this.#listeners.has(listener);
		this.#listeners.add(listener);
		if (fresh && this.#latest) {
			const outcome = this.#latest;
			this.query.site.batch.within(() => listener.adopted(this, outcome), context);
		}
		if (!this.#started) {
			this.#started = true;
			void this.#load().finally(() => this.#settle());
		}
		return this.#ready?.promise ?? Promise.resolve();
	}
	unsubscribe(listener: ReadSubscriber): void {
		if (this.#listeners.delete(listener) && !this.#listeners.size) this.query.close();
	}
	rebound(): void {
		if (this.#started) void this.#load();
	}
	closed(): void {
		this.#loading?.abort();
		this.#target.sharing?.shared.closed(this.#key);
		this.#settle();
	}
	adopt(run: ReadRun): void {
		if (this.query.closed) return;
		let outcome: ReadOutcome;
		try {
			if (run.kind === "failed") outcome = run;
			else if (run.kind === "count") outcome = { kind: "value", value: run.count };
			else {
				const shape = this.#shape as Extract<LiveShape, { kind: "rows" }>;
				outcome = {
					kind: "value",
					value: shape.present(
						this.#rows!.decode(run.result.rows, this.#target, this.query.context, run.result.ids),
						run.result.more,
					),
				};
			}
		} catch (error) {
			outcome = { kind: "failed", error };
		}
		this.#latest = outcome;
		for (const listener of this.#listeners) listener.adopted(this, outcome);
		this.#settle();
	}
	#settle(): void {
		this.#ready?.resolve();
		this.#ready = undefined;
	}
	async #load(): Promise<void> {
		if (this.query.closed) return;
		const cancel = new AbortController();
		this.#loading?.abort();
		this.#loading = cancel;
		try {
			await this.#read.load(withAbortSignal(cancel.signal, this.query.context));
		} finally {
			if (this.#loading === cancel) this.#loading = undefined;
		}
	}
}
