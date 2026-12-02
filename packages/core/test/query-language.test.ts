import { expect, it } from "vitest";
import { bool, hostKind, int, obj, opt, str } from "../src/contracts/index.ts";
import { checkExposedOnce, defineColumns } from "../src/store/column-set.ts";
import {
	and,
	checkNode,
	compile,
	compileWhere,
	ColumnRef,
	Condition,
	compileSet,
	concat,
	add,
	max,
	columnsOf,
	Expression,
	eq,
	exists,
	existsNode,
	NODE_DEPTH,
	not,
	type WhereNode,
} from "../src/store/expression.ts";
import { matches } from "../src/store/evaluate.ts";
import { host } from "../src/store/host-column.ts";
import { json } from "../src/store/json-column.ts";
import { decodeCursor, encodeCursor, query } from "../src/store/query.ts";
import { defineTable } from "../src/store/table.ts";
import { evolveTable } from "../src/store/table-evolve.ts";

const publicColumns = defineColumns("records.public", {
	columns: { id: str(), group: str(), enabled: opt(bool()) },
	key: ["id"],
	indexes: { grouped: ["group"] },
});
const records = defineTable("records", {
	version: 1,
	columns: { ...publicColumns.columns, private: str() },
	key: ["id"],
	indexes: { group_records: ["group", "id"] },
	exposes: publicColumns,
});
const tags = defineColumns("records.tags", {
	columns: { record: str(), tag: str() },
	key: ["record", "tag"],
	indexes: { tagged: ["tag"] },
});

it("joined DSL conditions qualify partner columns and keep the outer columns local", () => {
	const own = defineTable("joined-copies", { version: 1, columns: { id: str(), parent: str() }, key: ["id"] });
	const selected = query(own)
		.join(publicColumns, (row) => ({ id: row.parent }))
		.where((row, partner) => and(eq(row.id, "copy"), eq(partner.group, "shared")));
	expect(selected.condition).toEqual({ and: [{ eq: ["id", "copy"] }, { eq: ["records.public:group", "shared"] }] });
	expect(columnsOf({ and: [{ isNull: "optional" }, { not: { isNull: "other" } }] })).toEqual(["optional", "other"]);
});

it.each([null, 1, { missing: new ColumnRef("id") }, { record: 1 }, { record: new ColumnRef("missing") }])(
	"existence conditions reject invalid matches without changing the query: %j",
	(match) => {
		const base = query(records);
		expect(() => base.where(() => new Condition("exists", [tags, match]))).toThrow(
			expect.objectContaining({ code: "invalid", reason: "args" }),
		);
		expect(base.condition).toBeUndefined();
	},
);

it("query conditions reject JSON columns and references to missing or foreign column sets", () => {
	const table = defineTable("json-filter", {
		version: 1,
		columns: { id: str(), payload: json(obj({ text: str() }), { version: 1 }) },
		key: ["id"],
	});
	expect(() => query(table).where(() => new Condition("eq", [new ColumnRef("payload"), "value"]))).toThrow(
		"is not queryable",
	);
	expect(() => checkNode({ eq: ["payload", "value"] }, table, "where")).toThrow("is not queryable");
	for (const ref of [new ColumnRef("id", "foreign"), new ColumnRef("missing", publicColumns.name)])
		expect(() => compile(publicColumns, new Condition("eq", [ref, "value"]))).toThrow("no column");
	const indexed = defineColumns("indexed-match", {
		columns: { id: str(), group: str(), note: str() },
		key: ["id"],
		indexes: { grouped: ["group"] },
	});
	expect(() => query(records).where((row) => exists(indexed, { note: row.id }))).toThrow("grouped (group)");
});

it.each([
	{ exists: null },
	{ exists: [] },
	{ exists: ["records.tags", [], null, 1] },
	{ exists: ["records.tags", [null], null] },
	{ exists: ["records.tags", [[1, "id"]], null] },
	{ exists: ["records.tags", [["record", "id", "extra"]], null] },
])("malformed existence data is refused before query compilation: %j", (node) => {
	expect(() => checkNode(node, publicColumns, "where")).toThrow(
		expect.objectContaining({ code: "invalid", reason: "args" }),
	);
});

it("nullable update expressions and plain JSON assignments compile while expressions cannot replace JSON", () => {
	const table = defineTable("json-assignments", {
		version: 1,
		columns: { id: str(), count: opt(int()), payload: json(obj({ text: str() }), { version: 1 }) },
		key: ["id"],
	});
	expect(compileSet(table, { count: new Expression("add", [null, 1]), payload: { text: "saved" } }, "update")).toEqual({
		count: { add: [null, 1] },
		payload: { json: { text: "saved" } },
	});
	expect(() => compileSet(table, { payload: new ColumnRef("id") }, "update")).toThrow(
		"json(...) columns take plain values",
	);
	expect(() => compileSet(table, { count: new Expression("col", [1]) }, "update")).toThrow('no column "1"');
});

it.each([
	[{ ne: ["group", "a"] }, { ne: ["records.public:group", "a"] }],
	[{ lt: ["group", "m"] }, { lt: ["records.public:group", "m"] }],
	[{ lte: ["group", "m"] }, { lte: ["records.public:group", "m"] }],
	[{ gt: ["group", "m"] }, { gt: ["records.public:group", "m"] }],
	[{ gte: ["group", "m"] }, { gte: ["records.public:group", "m"] }],
	[{ prefix: ["group", "team/"] }, { prefix: ["records.public:group", "team/"] }],
	[{ inArray: ["group", ["a", "b"]] }, { inArray: ["records.public:group", ["a", "b"]] }],
	[{ isNull: "enabled" }, { isNull: "records.public:enabled" }],
	[{ not: { eq: ["id", "r1"] } }, { not: { eq: ["records.public:id", "r1"] } }],
	[
		{ or: [{ eq: ["id", "r1"] }, { eq: ["id", "r2"] }] },
		{ or: [{ eq: ["records.public:id", "r1"] }, { eq: ["records.public:id", "r2"] }] },
	],
] satisfies [WhereNode, WhereNode][])(
	"condition %j keeps its own columns and qualifies the joined side",
	(condition, qualified) => {
		const original = structuredClone(condition),
			own = query(records);
		expect(own.whereNode(publicColumns, condition).condition).toEqual(condition);
		const copies = query(
			defineTable("condition-copies", { version: 1, columns: { id: str(), parent: str() }, key: ["id"] }),
		);
		expect(
			copies.join(publicColumns, (row) => ({ id: row.parent })).whereNode(publicColumns, condition).condition,
		).toEqual(qualified);
		expect(condition).toEqual(original);
		expect(own.condition).toBeUndefined();
	},
);

it("query ordering rejects unavailable, optional, repeated and mixed-direction columns without changing the base query", () => {
	const table = defineTable("order-contracts", {
		version: 1,
		columns: { id: str(), rank: int(), optional: opt(str()) },
		key: ["id"],
	});
	const base = query(table);
	expect(() => base.orderBy(() => new ColumnRef<string, "str">("missing"))).toThrow("expected a non-opt");
	expect(() => base.orderBy((row) => row.optional)).toThrow("expected a non-opt");
	const ascending = base.orderBy((row) => row.rank, "asc");
	expect(() => ascending.orderBy((row) => row.rank)).toThrow('"rank" twice');
	expect(() => ascending.orderBy((row) => row.id, "desc")).toThrow("one direction");
	expect(ascending.order).toEqual({ columns: ["rank", "id"], direction: "asc" });
	expect(base.order).toEqual({ columns: ["id"], direction: "asc" });
});

it("update expressions reject incompatible assignments before producing a write plan", () => {
	const table = defineTable("assignment-contracts", {
		version: 1,
		columns: { id: str(), count: int(), label: str() },
		key: ["id"],
	});
	for (const values of [
		null,
		[],
		{},
		{ absent: 1 },
		{ count: undefined },
		{ count: null },
		{ count: new ColumnRef("absent") },
		{ count: new ColumnRef("label") },
		{ label: add(1, 2) },
		{ count: concat("a", "b") },
		{ label: max(1, 2) },
		{ count: new Expression("replacePrefix", ["old", "o", "n"]) },
	])
		expect(() => compileSet(table, values, "update")).toThrow(
			expect.objectContaining({ code: "invalid", reason: "args" }),
		);
});

it("condition compilation rejects invalid DSL inputs and references outside the selected table", () => {
	const invalid: [unknown, string][] = [
		[{}, "expected a condition"],
		[new Condition("eq", ["group", "a"]), "expected a column reference"],
		[new Condition("eq", [new ColumnRef("missing"), "a"]), 'no column "missing"'],
		[new Condition("eq", [new ColumnRef("group", "foreign"), "a"]), 'no column "group"'],
		[new Condition("prefix", [new ColumnRef("enabled"), "a"]), "prefix needs a str() column"],
		[new Condition("inArray", [new ColumnRef("group"), "a"]), "inArray needs an array"],
	];
	for (const [condition, message] of invalid) expect(() => compileWhere(records, condition, "update")).toThrow(message);
});

it("validates public column layouts without changing persisted table fingerprints", () => {
	expect(publicColumns.refs.group.set).toBe("records.public");
	expect(
		defineTable("records", {
			version: 1,
			columns: { ...publicColumns.columns, private: str() },
			key: ["id"],
			indexes: { group_records: ["group", "id"] },
		}).fingerprint,
	).toBe(records.fingerprint);
	expect(evolveTable(records, (table) => table.add("note", opt(str()))).exposes).toBe(publicColumns);
	expect(evolveTable(records, (table) => table.drop("enabled"), { exposes: "none" }).exposes).toBeUndefined();
	const narrow = defineColumns("records.public", { columns: { id: str() }, key: ["id"] });
	expect(evolveTable(records, (table) => table.drop("enabled"), { exposes: narrow }).exposes).toBe(narrow);
	expect(() => evolveTable(records, (table) => table.drop("enabled"))).toThrow('the table has no column "enabled"');
});

it("rejects unusable or conflicting column exposures at declaration time", () => {
	expect(() =>
		defineColumns("data.public", {
			columns: { id: str(), meta: json(obj({}), { version: 1 }) },
			key: ["id"],
		}),
	).toThrow("json(...) is not in a column set");
	expect(() =>
		defineTable("records", {
			version: 1,
			columns: { ...publicColumns.columns, group: int() },
			key: ["id"],
			exposes: publicColumns,
		}),
	).toThrow('column "group" is declared differently');
	expect(() =>
		defineTable("records", {
			version: 1,
			columns: publicColumns.columns,
			key: ["id"],
			exposes: publicColumns,
		}),
	).toThrow("no leading prefix");
	expect(() => checkExposedOnce({ name: "copy", exposes: publicColumns }, [records], "owner")).toThrow(
		'exposed by tables "records" and "copy"',
	);
});

it("keeps compiled existence dependencies and query revisions independent", () => {
	const first = query(records).where((row) => exists(tags, { record: row.id }, (tag) => eq(tag.tag, "urgent")));
	const second = first.where((row) => not(exists(publicColumns, { id: row.id }, (item) => eq(item.group, "other"))));
	expect(first.condition).toEqual({ exists: ["records.tags", [["record", "id"]], { eq: ["tag", "urgent"] }] });
	expect([...first.expected.keys()]).toEqual(["records.tags"]);
	expect([...second.expected.keys()]).toEqual(["records.tags", "records.public"]);
	expect(second.expected.get("records.tags")).not.toBe(first.expected.get("records.tags"));
	expect([...first.expected.get("records.tags")!.keys()]).toEqual(["record", "tag"]);
});

it("names joined columns and cursor values by their side while leaving the original query unchanged", () => {
	const base = query(
		defineTable("copies", { version: 1, columns: { ...publicColumns.columns, private: str() }, key: ["id"] }),
	);
	const joined = base
		.join(publicColumns, (row) => ({ id: row.group }))
		.whereNode(publicColumns, compile(publicColumns, eq(publicColumns.refs.group, "shared")))
		.orderBy((_, partner) => partner.group, "desc");
	expect(joined.condition).toEqual({ eq: ["records.public:group", "shared"] });
	expect(joined.order).toEqual({ columns: ["records.public:group", "id"], direction: "desc" });
	expect(joined.column("records.public:group")).toBe(publicColumns.byName.get("group"));
	expect(joined.column("id")).toBe(base.table.byName.get("id"));
	expect(base.joined).toBeUndefined();
	const cursor = encodeCursor("owner:records", joined.order, ["shared", "r1"]);
	expect(decodeCursor(records, "owner:records", joined.order, cursor, (name) => joined.column(name))).toEqual([
		"shared",
		"r1",
	]);
});

it("rewrites only the enclosing side of conditions passed to a joined query", () => {
	const own = defineTable("notes", { version: 1, columns: { id: str(), parent: str() }, key: ["id"] });
	const node = compile(
		publicColumns,
		and(
			eq(publicColumns.refs.group, "shared"),
			exists(tags, { record: publicColumns.refs.id }, (row) => eq(row.tag, "urgent")),
		),
	);
	const selected = query(own)
		.join(publicColumns, (row) => ({ id: row.parent }))
		.whereNode(publicColumns, node);
	expect(selected.condition).toEqual({
		and: [
			{ eq: ["records.public:group", "shared"] },
			{ exists: ["records.tags", [["record", "records.public:id"]], { eq: ["tag", "urgent"] }] },
		],
	});
	expect(node).toEqual({
		and: [{ eq: ["group", "shared"] }, { exists: ["records.tags", [["record", "id"]], { eq: ["tag", "urgent"] }] }],
	});
});

it("requires bounded matches, whole join keys, one joined set and matching scalar types", () => {
	expect(() => query(records).where((row) => exists(tags, { tag: row.id, record: row.group }))).not.toThrow();
	const unindexed = defineColumns("other.public", { columns: { id: str(), value: str() }, key: ["id"] });
	expect(() => query(records).where((row) => exists(unindexed, { value: row.id }))).toThrow("no leading prefix");
	expect(() => query(records).join(tags, (row) => ({ record: row.id }))).toThrow("covers the whole key");
	expect(() => query(records).join(publicColumns, (row) => ({ id: row.id }))).toThrow("table's own");
	const own = defineTable("numbers", { version: 1, columns: { id: int(), record: str() }, key: ["id"] });
	expect(() => query(own).join(publicColumns, (row) => ({ id: row.id as never }))).toThrow("differ in type");
	const joined = query(own).join(publicColumns, (row) => ({ id: row.record }));
	expect(() => joined.join(tags, (row) => ({ record: row.record, tag: row.record }))).toThrow("one set");
});

it("validates the entire condition data tree before accepting it", () => {
	const invalid: unknown[] = [
		null,
		[],
		{},
		{ eq: ["id", "a"], ne: ["id", "b"] },
		{ wat: [] },
		{ eq: ["absent", "x"] },
		{ eq: ["id", null] },
		{ eq: ["id", Infinity] },
		{ eq: ["id"] },
		{ inArray: ["id", "x"] },
		{ prefix: ["enabled", "x"] },
		{ and: "x" },
		{ isNull: 1 },
		{ exists: ["records.tags", [], null] },
		{ exists: ["records.tags", [["record", 1]], null] },
		{ exists: ["records.tags", [["record", "id"]], { unknown: "bad" }] },
	];
	for (const node of invalid) expect(() => query(records).whereNode(publicColumns, node)).toThrow();
	let node: unknown = { eq: ["id", "a"] };
	for (let i = 0; i < NODE_DEPTH; i++) node = { not: node };
	expect(() => checkNode(node, publicColumns, "condition")).not.toThrow();
	expect(() => checkNode({ not: node }, publicColumns, "condition")).toThrow("nested deeper");
});

it("checks host keys in condition data and refuses existence tests in writes or the row evaluator", () => {
	const kind = hostKind("project", { id: str() });
	const projects = defineColumns("project.public", { columns: { id: host(kind) }, key: ["id"] });
	expect(compile(projects, eq(projects.refs.id, kind({ id: "p" })))).toEqual({ eq: ["id", "project|p"] });
	expect(() => checkNode({ eq: ["id", "wrong|p"] }, projects, "condition")).toThrow("no address key");
	expect(() => checkNode({ lt: ["id", "project|p"] }, projects, "condition")).toThrow("host(...)");
	const condition = existsNode(tags, { record: publicColumns.refs.id }, { eq: ["tag", "urgent"] });
	expect(() => compileWhere(records, condition, "update")).toThrow("not for writes");
	expect(() => matches({ exists: ["records.tags", [["record", "id"]], null] }, { id: "r" })).toThrow(
		"not evaluated in memory",
	);
	expect(() => query(records).where((row) => existsNode(tags, { record: row.id }, { eq: ["missing", "x"] }))).toThrow(
		'no column "missing"',
	);
});
