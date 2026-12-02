import { expect, test } from "vitest";
import { arr, bool, int, num, opt, str } from "../src/contracts/index.ts";
import { defineColumns, defineTable, query } from "../src/store/index.ts";

test("table declarations reject invalid versions and accept both safe-integer boundaries", () => {
	for (const version of [-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])
		expect(() => defineTable("versioned", { version, columns: { id: int() }, key: ["id"] })).toThrow(
			/positive integer/,
		);
	for (const version of [1, Number.MAX_SAFE_INTEGER])
		expect(defineTable("versioned", { version, columns: { id: int() }, key: ["id"] }).version).toBe(version);
});

test.each([
	{ label: "empty key", fields: { key: [] }, error: /key has no column/ },
	{ label: "non-array key", fields: { key: "id" }, error: /array of column names/ },
	{ label: "unknown key", fields: { key: ["absent"] }, error: /no column "absent"/ },
	{ label: "duplicate key", fields: { key: ["id", "id"] }, error: /occurs twice/ },
	{ label: "optional key", fields: { columns: { id: opt(str()) } }, error: /non-opt str/ },
	{ label: "fractional key", fields: { columns: { id: num() } }, error: /non-opt str/ },
	{ label: "boolean key", fields: { columns: { id: bool() } }, error: /non-opt str/ },
	{ label: "unsupported column", fields: { columns: { id: arr(str()) } }, error: /expected str/ },
	{ label: "index name", fields: { indexes: { "By-ID": ["id"] } }, error: /expected \[a-z0-9_\]/ },
	{ label: "index column", fields: { indexes: { by_missing: ["absent"] } }, error: /no column "absent"/ },
])("a rejected $label does not affect a later table declaration", ({ fields, error }) => {
	expect(() =>
		Reflect.apply(defineTable, undefined, ["checked", { version: 1, columns: { id: str() }, key: ["id"], ...fields }]),
	).toThrow(error);
	const valid = defineTable("checked", { version: 1, columns: { id: str() }, key: ["id"], indexes: { by_id: ["id"] } });
	expect(valid.key).toEqual(["id"]);
	expect([...valid.indexes]).toEqual([["by_id", ["id"]]]);
});

test("column-set keys must exist and match the exposing table's key", () => {
	expect(() => defineColumns("empty", { columns: { id: str() }, key: [] })).toThrow(/key has no column/);
	const columns = { id: str(), alias: str() };
	const visible = defineColumns("visible", { columns, key: ["alias"] });
	expect(() => defineTable("items", { version: 1, columns, key: ["id"], exposes: visible })).toThrow(/keys differ/);
	const table = defineTable("items", { version: 1, columns, key: ["alias"], exposes: visible });
	expect(query(table).whereNode(visible, { eq: ["id", "a"] }).condition).toEqual({ eq: ["id", "a"] });
});

test("a query rejects filters and join matches that do not belong to either declared side", () => {
	const table = defineTable("items", { version: 1, columns: { id: str() }, key: ["id"] });
	const other = defineColumns("other", { columns: { id: str() }, key: ["id"] });
	const read = query(table);
	expect(() => read.whereNode(other, { eq: ["id", "a"] })).toThrow(
		expect.objectContaining({ code: "invalid", reason: "args" }),
	);
	expect(() => Reflect.apply(read.join, read, [other, () => ({ absent: table.refs.id })])).toThrow(
		expect.objectContaining({ code: "invalid", reason: "args" }),
	);
	expect(read.join(other, (row) => ({ id: row.id })).joined?.pairs).toEqual([["id", "id"]]);
	expect(read.condition).toBeUndefined();
});
