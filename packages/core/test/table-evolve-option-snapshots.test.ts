import { expect, test } from "vitest";
import { int } from "../src/contracts/index.ts";
import { defineColumns, defineTable, evolveTable, type EvolveOptions } from "../src/store/index.ts";

test.each(["none", "columns"] as const)("table evolution captures the %s exposure before running edits", (initial) => {
	const columns = defineColumns("evolve-options.rows", { columns: { id: int() }, key: ["id"] });
	const previous = defineTable("rows", { version: 1, columns: { id: int() }, key: ["id"], exposes: columns });
	const options: { exposes: EvolveOptions["exposes"] } = { exposes: initial === "none" ? "none" : columns };
	const evolved = evolveTable(
		previous,
		(editor) => {
			options.exposes = initial === "none" ? columns : "none";
			return editor;
		},
		options,
	);
	expect(evolved.exposes).toBe(initial === "none" ? undefined : columns);
	expect(evolved.version).toBe(2);
	expect(previous.exposes).toBe(columns);
});
