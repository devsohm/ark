import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bool, int, num, opt, str } from "../src/contracts/index.ts";
import { defineTable } from "../src/store/table.ts";
import type { Columns } from "../src/store/columns.ts";

test("numeric table columns preserve fractional values, defaults and cleared optional cells", () => {
	const table = defineTable("scalar-defaults", {
		version: 1,
		columns: {
			id: str(),
			reading: num({ default: 2.5 }),
			count: int({ default: 3 }),
			enabled: bool({ default: false }),
			label: str({ default: "untitled" }),
			optional: opt(num()),
		},
		key: ["id"],
	});
	expect(table.rows.put({ id: "a" }, 1)).toMatchObject({
		params: ["a", 2.5, 3, 0, "untitled", null, 1],
		row: { id: "a", reading: 2.5, count: 3, enabled: false, label: "untitled" },
	});
	expect(table.rows.put({ id: "b", reading: -0.75, optional: 0.125, enabled: true }, 1).params).toEqual([
		"b",
		-0.75,
		3,
		1,
		"untitled",
		0.125,
		1,
	]);
	expect(
		table.rows.decode({ id: "b", reading: -0.75, count: 3, enabled: 1, label: "untitled", optional: 0.125 }, context),
	).toEqual({
		id: "b",
		reading: -0.75,
		count: 3,
		enabled: true,
		label: "untitled",
		optional: 0.125,
	});
	for (const reading of [Number.NaN, Infinity, -Infinity, "2.5", null, {}])
		expect(() => table.rows.put({ id: "bad", reading }, 1)).toThrow(/not a num value/);
});

test("table declarations refuse invalid names, ambiguous names, constraints and invalid scalar defaults", () => {
	const invalid: { columns: Columns; reason: RegExp }[] = [
		{ columns: { "bad-name": str() }, reason: /expected \[A-Za-z_/ },
		{ columns: { ID: str() }, reason: /only in case/ },
		{ columns: { bounded: str({ min: 1 }) }, reason: /not supported/ },
		{ columns: { reading: opt(num({ default: 1 })) }, reason: /has no default/ },
		{ columns: { reading: num({ default: Infinity }) }, reason: /not a num value/ },
		{ columns: { count: int({ default: 1.25 }) }, reason: /not a int value/ },
	];
	for (const { columns, reason } of invalid)
		expect(() =>
			defineTable("invalid-columns", { version: 1, columns: { id: str(), ...columns }, key: ["id"] }),
		).toThrow(reason);
});
