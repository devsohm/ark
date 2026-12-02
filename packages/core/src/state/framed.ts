import { BACKGROUND_CONTEXT, type Context } from "@ark/core/context";
import type { Op } from "@ark/core/json-changes";
import { ObjectsError } from "../data/index.ts";
import type { JsonValue } from "@ark/core/json";
import type { Batch } from "./batch.ts";
import { Source, handedOut, NONE_START, type WatchStart } from "./watchable.ts";

export type FramedOwner = { readonly label: string; report(error: unknown): void };
export interface Demand {
	resume(): void;
	pause(): void;
}
type State =
	| { readonly kind: "loading" }
	| { readonly kind: "value"; readonly value: JsonValue }
	| { readonly kind: "failed"; readonly error: unknown; readonly last: JsonValue | undefined }
	| { readonly kind: "detached"; readonly error: unknown };
const NO_VALUE = Symbol("no value");
const TOLD = Symbol("failure delivered");
export abstract class FramedSource extends Source {
	readonly #owner: FramedOwner;
	#state: State = { kind: "loading" };
	#framed: JsonValue | typeof NO_VALUE | typeof TOLD | undefined;
	#ops: Op[] | undefined;
	#demand: { reader: Demand; queued: boolean } | undefined;
	#failing = false;
	constructor(batch: Batch, owner: FramedOwner) {
		super(batch);
		this.#owner = owner;
	}
	get ready(): boolean {
		return this.#state.kind === "value";
	}
	get failure(): { readonly error: unknown } | undefined {
		return this.#state.kind === "failed" ? this.#state : undefined;
	}
	get detached(): boolean {
		return this.#state.kind === "detached";
	}
	get value(): JsonValue {
		const state = this.#state;
		if (state.kind === "value") return state.value;
		if (state.kind === "loading")
			throw new ObjectsError({ code: "not_ready", message: `${this.#owner.label}: read before its first value` });
		throw state.error;
	}
	override start(): WatchStart {
		const state = this.#state;
		if (state.kind === "loading") return NONE_START;
		return state.kind === "detached" ? { kind: "failed", error: state.error, last: undefined } : state;
	}
	arm(reader: Demand): void {
		this.#demand = { reader, queued: false };
		this.#checkDemand();
	}
	protected override followed(): void {
		this.#checkDemand();
	}
	protected override unfollowed(): void {
		this.#checkDemand();
	}
	#checkDemand(): void {
		const demand = this.#demand;
		if (demand === undefined || demand.queued) return;
		demand.queued = true;
		queueMicrotask(() => {
			demand.queued = false;
			if (this.detached) return;
			if (this.followers > 0) demand.reader.resume();
			else this.batch.within(() => demand.reader.pause(), BACKGROUND_CONTEXT);
		});
	}
	protected vacate(): void {
		if (this.detached) return;
		this.#state = { kind: "loading" };
		this.#framed = undefined;
		this.#ops = undefined;
		this.#failing = false;
		for (const dependent of this.dependents) dependent.invalidate();
	}
	protected quiet(): void {
		this.#failing = true;
	}
	protected set(value: JsonValue): void {
		if (!this.#list()) return;
		this.#failing = false;
		this.#state = { kind: "value", value };
		this.#ops = undefined;
		for (const dependent of this.dependents) dependent.invalidate();
	}
	protected update(value: JsonValue, ops: readonly Op[]): void {
		const listed = this.#framed !== undefined;
		const keepOps = this.#state.kind === "value" && (!listed || this.#ops !== undefined);
		if (!this.#list()) return;
		this.#failing = false;
		this.#state = { kind: "value", value };
		if (this.#framed === undefined || !keepOps) this.#ops = undefined;
		else if (listed) for (const op of ops) this.#ops!.push(op);
		else this.#ops = [...ops];
		for (const dependent of this.dependents) dependent.invalidate();
	}
	protected failWith(error: unknown): void {
		if (!this.#list()) return;
		const state = this.#state;
		if (!this.#failing) this.#owner.report(handedOut(error));
		this.#failing = true;
		this.#ops = undefined;
		this.#state = {
			kind: "failed",
			error,
			last: state.kind === "value" ? state.value : state.kind === "failed" ? state.last : undefined,
		};
		for (const dependent of this.dependents) dependent.invalidate();
	}
	deliver(context: Context): void {
		const before = this.#framed,
			state = this.#state,
			said = this.#ops;
		this.#framed = undefined;
		this.#ops = undefined;
		if (state.kind === "value") {
			const ops =
				before === NO_VALUE || before === TOLD
					? [["r", state.value] as const]
					: (said ?? this.batch.difference(before!, state.value));
			if (ops.length) this.publish(state.value, ops, false, context);
		} else if (state.kind === "failed" && before !== TOLD) this.failWatches(state.error, context);
	}
	protected end(error: Error): void {
		this.#state = { kind: "detached", error };
		this.#framed = undefined;
		this.#ops = undefined;
		this.endWatches();
	}
	#list(): boolean {
		if (this.detached) return false;
		// Capture once per batch so several writes publish one diff from the last delivered value.
		if (this.watched && this.#framed === undefined) {
			this.#framed = this.#state.kind === "value" ? this.#state.value : this.#state.kind === "failed" ? TOLD : NO_VALUE;
			this.batch.changed(this);
		}
		return true;
	}
}
