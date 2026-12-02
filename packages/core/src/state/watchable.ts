import { awaitWithContext, type Context } from "@ark/core/context";
import { ObjectsError } from "../data/index.ts";
import type { Op } from "@ark/core/json-changes";
import type { JsonValue } from "@ark/core/json";
import { Watch, type Watchable, type WatchCall, type WatchEnd } from "@ark/core/watch";
import type { Batch } from "./batch.ts";

export interface Subscriber {
	advance(call: WatchCall<JsonValue>, context: Context): void;
	end(end: WatchEnd): void;
	endAfterDelivery(): void;
}
export interface Dependent {
	invalidate(): void;
	sourceRetired(visited: Set<Dependent>): void;
}
export type WatchStart =
	| { readonly kind: "value"; readonly value: JsonValue }
	| { readonly kind: "failed"; readonly error: unknown; readonly last: JsonValue | undefined }
	| { readonly kind: "none" };
export const NONE_START: WatchStart = { kind: "none" };
const ended: WatchEnd = { kind: "ended" };

export function handedOut<E>(error: E): E {
	if (error instanceof Error) void error.stack;
	return error;
}

export abstract class Source implements Watchable<JsonValue> {
	readonly dependents = new Set<Dependent>();
	protected readonly batch: Batch;
	#watches: Set<Watch<JsonValue>> | undefined;
	#subscribers: Set<Subscriber> | undefined;
	#followers = 0;
	constructor(batch: Batch) {
		this.batch = batch;
	}
	abstract get value(): JsonValue;
	abstract deliver(context: Context): void;
	get followers(): number {
		return this.#followers;
	}
	follow(): void {
		if (this.#followers++ === 0) this.followed();
	}
	unfollow(): void {
		if (--this.#followers === 0) this.unfollowed();
	}
	protected followed(): void {}
	protected unfollowed(): void {}
	get watched(): boolean {
		return (this.#watches?.size ?? 0) > 0 || (this.#subscribers?.size ?? 0) > 0;
	}
	start(): WatchStart {
		try {
			return { kind: "value", value: this.value };
		} catch (error) {
			return { kind: "failed", error, last: undefined };
		}
	}
	async watch(context: Context): Promise<Watch<JsonValue>> {
		if (valueless(this)) return openWhenValued(this, () => this.openWatch(context), context);
		return this.openWatch(context);
	}
	openWatch(context: Context): Watch<JsonValue> {
		this.batch.assertOutside("watch");
		const initial = this.start();
		if (initial.kind === "none") throw this.unreadable();
		let value: JsonValue;
		if (initial.kind === "value") value = initial.value;
		else {
			if (initial.last === undefined) throw initial.error;
			value = initial.last;
		}
		const watches = (this.#watches ??= new Set());
		const watch = new Watch(
			value,
			() => {
				watches.delete(watch);
				this.unfollow();
			},
			this.batch.reportListener,
		);
		watches.add(watch);
		this.follow();
		if (context.abortSignal) watch.observeAbort(context.abortSignal);
		if (initial.kind === "failed") watch.fail(initial.error, context);
		return watch;
	}
	unreadable(): unknown {
		try {
			void this.value;
		} catch (error) {
			return error;
		}
		return undefined;
	}
	subscribe(subscriber: Subscriber): void {
		const subscribers = (this.#subscribers ??= new Set());
		if (subscribers.has(subscriber)) return;
		subscribers.add(subscriber);
		this.follow();
	}
	unsubscribe(subscriber: Subscriber): void {
		if (this.#subscribers?.delete(subscriber)) this.unfollow();
	}
	protected changed(): void {
		if (this.watched) this.batch.changed(this);
		for (const dependent of this.dependents) dependent.invalidate();
	}
	protected retiredInBatch(): void {
		const visited = new Set<Dependent>();
		for (const dependent of this.dependents) dependent.sourceRetired(visited);
	}
	protected publish(value: JsonValue, ops: readonly Op[], retired: boolean, context: Context): void {
		this.forward({ kind: "value", value, ops, retired }, context);
	}
	protected forward(call: WatchCall<JsonValue>, context: Context): void {
		if (this.#watches) for (const watch of this.#watches) watch.advance(call, context);
		if (this.#subscribers) for (const subscriber of this.#subscribers) subscriber.advance(call, context);
	}
	protected failWatches(error: unknown, context: Context): void {
		this.forward({ kind: "failed", error: handedOut(error) }, context);
	}
	protected endWatchesAfterDelivery(): void {
		if (this.#watches) for (const watch of [...this.#watches]) watch.endAfterDelivery();
		if (!this.#subscribers) return;
		const subscribers = [...this.#subscribers];
		this.#subscribers.clear();
		for (const subscriber of subscribers) {
			this.unfollow();
			subscriber.endAfterDelivery();
		}
	}
	protected endWatches(): void {
		if (this.#watches) for (const watch of this.#watches) watch.end(ended);
		if (!this.#subscribers) return;
		const subscribers = [...this.#subscribers];
		this.#subscribers.clear();
		for (const subscriber of subscribers) {
			this.unfollow();
			subscriber.end(ended);
		}
	}
}

export class Constant<T extends JsonValue = JsonValue> implements Watchable<T> {
	readonly value: T;
	constructor(value: T) {
		this.value = value;
	}
	async watch(context: Context): Promise<Watch<T>> {
		return this.openWatch(context);
	}
	openWatch(context: Context): Watch<T> {
		const watch = new Watch(
			this.value,
			() => {},
			() => {},
		);
		if (context.abortSignal) watch.observeAbort(context.abortSignal);
		return watch;
	}
}
export function constant<const T extends JsonValue>(value: T): Watchable<T> {
	return new Constant(value);
}

export function valueless(source: Source): boolean {
	return source.start().kind === "none";
}
export function notReady(error: unknown): boolean {
	return error instanceof ObjectsError && error.code === "not_ready";
}
export async function openWhenValued<W>(source: Source, open: () => W, context: Context): Promise<W> {
	const first = Promise.withResolvers<void>();
	const waiting: Subscriber = {
		advance: () => first.resolve(),
		end: () => first.resolve(),
		endAfterDelivery: () => first.resolve(),
	};
	source.subscribe(waiting);
	try {
		if (valueless(source)) await awaitWithContext(first.promise, context);
		return open();
	} finally {
		source.unsubscribe(waiting);
	}
}
