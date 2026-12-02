import type { TelemetryMetrics } from "@ark/telemetry";
import type { Context } from "@ark/core/context";
import { invalid } from "../data/internal.ts";
import { coreMetrics, type CoreMetrics } from "../telemetry/instrumentation.ts";
import { diffRevisions, type Op } from "@ark/core/json-changes";
import type { JsonValue } from "@ark/core/json";

export type BatchError =
	| { readonly kind: "listener_error"; readonly error: unknown }
	| { readonly kind: "delivery_failed"; readonly error: unknown };
export interface Delivered {
	deliver(context: Context): void;
}

export class Batch {
	readonly reportListener: (error: unknown) => void;
	readonly #report: (error: BatchError) => void;
	readonly #metrics: CoreMetrics;
	#running = false;
	#computing = false;
	#flushing = false;
	#deliveries: Delivered[] = [];
	#flushes: ((context: Context) => void)[] = [];
	#deferred: (() => void)[] = [];
	#scheduled: (() => void)[] | undefined;
	#frames: Map<JsonValue | undefined, Map<JsonValue, readonly Op[]>> | undefined;

	constructor(report: (error: BatchError) => void, metrics: TelemetryMetrics | undefined) {
		this.#report = report;
		this.#metrics = coreMetrics(metrics);
		this.reportListener = (error) => report({ kind: "listener_error", error });
	}
	get running(): boolean {
		return this.#running;
	}
	assertOutside(operation: string): void {
		if (this.#running) throw invalid("reentrant", `${operation} inside a commit or a derive compute`);
	}
	assertNotComputing(operation: string): void {
		if (this.#computing) throw invalid("reentrant", `${operation} inside a derive compute or a compose`);
	}
	run<T>(work: () => T): T {
		const previous = this.#running;
		this.#running = true;
		try {
			return work();
		} finally {
			this.#running = previous;
		}
	}
	compute<T>(work: () => T): T {
		const previous = this.#computing;
		this.#computing = true;
		try {
			return this.run(work);
		} finally {
			this.#computing = previous;
		}
	}
	commit(adopt: () => void, context: Context): void {
		this.run(() => {
			try {
				adopt();
				for (const source of this.#deliveries) {
					try {
						source.deliver(context);
					} catch (error) {
						this.#report({ kind: "delivery_failed", error });
					}
				}
				this.#flushing = true;
				for (const flush of this.#flushes) {
					try {
						flush(context);
					} catch (error) {
						this.#report({ kind: "delivery_failed", error });
					}
				}
			} finally {
				this.#deliveries = [];
				this.#flushes = [];
				this.#flushing = false;
				this.#frames = undefined;
			}
		});
		if (this.#deferred.length > 0) {
			const work = this.#deferred;
			this.#deferred = [];
			this.commit(() => {
				for (const adopt of work) adopt();
			}, context);
		}
	}
	within(adopt: () => void, context: Context): void {
		// A link closing while it sends must publish its departure in the next batch.
		if (this.#flushing) this.#deferred.push(adopt);
		else if (this.#running) adopt();
		else this.commit(adopt, context);
	}
	soon(adopt: () => void, context: Context): void {
		if (this.#scheduled) {
			this.#scheduled.push(adopt);
			return;
		}
		const work = [adopt];
		this.#scheduled = work;
		queueMicrotask(() => {
			this.#scheduled = undefined;
			this.commit(() => {
				for (const adopt of work) adopt();
			}, context);
		});
	}
	changed(source: Delivered): void {
		this.#deliveries.push(source);
	}
	difference(before: JsonValue | undefined, after: JsonValue): readonly Op[] {
		const frames = (this.#frames ??= new Map());
		let following = frames.get(before);
		if (!following) frames.set(before, (following = new Map()));
		let ops = following.get(after);
		if (!ops) {
			ops = before === undefined ? [["r", after]] : diffRevisions(before, after);
			following.set(after, ops);
		}
		return ops;
	}
	flushing(flush: (context: Context) => void): void {
		this.#flushes.push(flush);
	}
	count(counter: "objects.derive.computes" | "objects.derive.diffs"): void {
		this.#metrics.counter(counter).add(1);
	}
}
