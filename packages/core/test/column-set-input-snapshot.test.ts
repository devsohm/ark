import { expect, test } from "vitest";
import { int, str } from "../src/contracts/index.ts";
import { defineColumns } from "../src/store/column-set.ts";
import { defineTable } from "../src/store/table.ts";

test("a computed column declaration can be spread into its exposing table", () => {
	const initial = { id: int() };
	const later = { id: str() };
	let reads = 0;
	const shared = defineColumns("computed.columns", {
		get columns() {
			return reads++ === 0 ? initial : later;
		},
		key: ["id"],
	});
	expect(() =>
		defineTable("computed.rows", {
			version: 1,
			columns: { ...shared.columns },
			key: ["id"],
			exposes: shared,
		}),
	).not.toThrow();
	expect(shared.columns).toBe(initial);
});

test("column validation does not replace the declaration's selected indexes", () => {
	let indexes: Readonly<Record<string, readonly "id"[]>> = {};
	const shared = defineColumns("computed.indexes", {
		columns: {
			get id() {
				indexes = { late: ["id"] };
				return int();
			},
		},
		key: ["id"],
		get indexes() {
			return indexes;
		},
	});
	expect([...shared.indexes]).toEqual([]);
});
