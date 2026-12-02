import type { Context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import type { SqliteValue } from "@ark/core/sqlite";
import { identity } from "./read.ts";
import type { StoredRead } from "./read-plan.ts";
import type { LiveTarget } from "./shared-read.ts";

type Decoded = { readonly stored: StoredRead | readonly SqliteValue[]; readonly row: JsonValue };
export class DecodedRows {
	readonly #keep: "rows" | "values";
	#previous: ReadonlyMap<unknown, Decoded> = new Map();
	#columns: readonly string[] | undefined;
	constructor(keep: "rows" | "values" = "rows") {
		this.#keep = keep;
	}
	decode(stored: readonly StoredRead[], target: LiveTarget, context: Context, ids?: readonly unknown[]): JsonValue[] {
		const rows: JsonValue[] = [],
			next = new Map<unknown, Decoded>(),
			key = target.spec.query.table.key;
		const columns = (this.#columns ??= stored.length ? Object.keys(stored[0]!) : undefined);
		for (let index = 0; index < stored.length; index++) {
			const each = stored[index]!;
			const id = ids ? ids[index] : identity(key, each),
				before = this.#previous.get(id);
			const unchanged =
				before !== undefined &&
				(before.stored === each ||
					columns!.every(
						(name, index) =>
							(this.#keep === "values"
								? (before.stored as readonly SqliteValue[])[index]
								: (before.stored as StoredRead)[name]) === each[name],
					));
			const row = unchanged ? before.row : target.decode(each, context);
			rows.push(row);
			next.set(
				id,
				unchanged ? before : { stored: this.#keep === "rows" ? each : columns!.map((name) => each[name]!), row },
			);
		}
		this.#previous = next;
		return rows;
	}
	reset(): void {
		this.#previous = new Map();
		this.#columns = undefined;
	}
}
