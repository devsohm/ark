import type { Context } from "@ark/core/context";
import { invalid } from "../data/internal.ts";
import { FramedSource, type FramedOwner } from "../state/internal.ts";
import type { Query } from "./query.ts";
import type { TableDefinition } from "./table.ts";
import type { ReadSite } from "./open-query.ts";
import { sharedRead, type SharedRead, type LiveTarget, type LiveShape, type ReadOutcome } from "./shared-read.ts";
export { DecodedRows } from "./decoded-rows.ts";
export type { LiveTarget, LiveShape } from "./shared-read.ts";

export function checkLiveQuery(table: TableDefinition, query: Query, limit: unknown, label: string): void {
	if (query.table !== table)
		throw invalid("args", `${label}: self.query: a query of table "${query.table.name}" over "${table.name}"`);
	if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
		throw invalid("args", `${label}: self.query: a limit is required, a positive integer`);
}
export class LiveQuery extends FramedSource {
	readonly #site: ReadSite;
	readonly #shape: LiveShape;
	#current: SharedRead | undefined;
	#next: SharedRead | undefined;
	constructor(site: ReadSite, owner: FramedOwner, shape: LiveShape) {
		super(site.batch, owner);
		this.#site = site;
		this.#shape = shape;
	}
	async load(target: LiveTarget, context: Context): Promise<void> {
		this.quiet();
		await this.read(target, context);
		if (this.failure !== undefined) throw this.failure.error;
	}
	read(target: LiveTarget, context: Context): Promise<void> {
		if (this.detached) return Promise.resolve();
		const read = sharedRead(this.#site, this.#shape, target, context);
		if (read !== this.#next) this.#next?.unsubscribe(this);
		this.#next = read;
		return read.subscribe(this, context);
	}
	adopted(read: SharedRead, outcome: ReadOutcome): void {
		if (this.detached) return;
		if (read === this.#next) {
			if (this.#current !== read) this.#current?.unsubscribe(this);
			this.#current = read;
			this.#next = undefined;
		} else if (read !== this.#current) return;
		if (outcome.kind === "failed") this.failWith(outcome.error);
		else this.set(outcome.value);
	}
	fail(error: unknown, context: Context): void {
		if (this.detached) return;
		this.#close();
		this.batch.within(() => this.failWith(error), context);
	}
	retire(): void {
		this.#close();
	}
	pause(): void {
		if (this.detached) return;
		this.#close();
		this.vacate();
	}
	detach(error: Error): void {
		this.#close();
		this.end(error);
	}
	#close(): void {
		this.#next?.unsubscribe(this);
		this.#current?.unsubscribe(this);
		this.#next = undefined;
		this.#current = undefined;
	}
}
