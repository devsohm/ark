import { expect, test } from "vitest";
import { int, obj, str } from "../src/contracts/index.ts";
import { defineTable, evolveTable, json, type TableDefinition } from "../src/store/index.ts";
import type { TableRecord } from "../src/store/catalog.ts";
import { historyOf, planTable } from "../src/store/table-history.ts";

const base = defineTable("deliveries", {
	version: 3,
	columns: { id: str(), attempts: int() },
	key: ["id"],
});
const changed = evolveTable(base, (table) => table.rows((row) => ({ attempts: row.attempts + 1 })));
const indexed = evolveTable(changed, (table) => table.index("by_attempts", ["attempts"]));

function saved(definition: TableDefinition, state: TableRecord["state"] = "ready"): TableRecord {
	return {
		table: "deliveries",
		version: definition.version,
		state,
		columns: definition.record,
		key: definition.key,
		fingerprint: definition.fingerprint,
		indexes: Object.fromEntries(definition.indexes),
	};
}

test.each([
	{ record: undefined, kind: "create", versions: [] },
	{ record: saved(base), kind: "migrate", versions: [4, 5], first: "begin" },
	{ record: saved(changed, "migrating"), kind: "migrate", versions: [4, 5], first: "resume" },
	{ record: saved(changed), kind: "migrate", versions: [5], first: "begin" },
	{ record: saved(indexed), kind: "ready", versions: [] },
])(
	"plans $kind from recorded version $record.version with phase $record.state",
	({ record, kind, versions, first }) => {
		const before = structuredClone(record);
		const plan = planTable(indexed, record, "delivery data");
		expect(plan.kind).toBe(kind);
		expect(plan.kind === "migrate" ? plan.versions.map((version) => version.version) : []).toEqual(versions);
		if (plan.kind === "migrate") expect(plan.first).toBe(first);
		expect(record).toEqual(before);
		expect(historyOf(indexed).map((version) => version.version)).toEqual([3, 4, 5]);
	},
);

test.each([
	{
		name: "the executable is older than the stored schema",
		code: base,
		record: saved(indexed),
		reason: /newer than the code/,
	},
	{
		name: "the executable no longer includes the stored base",
		code: defineTable("deliveries", { version: 8, columns: { id: str() }, key: ["id"] }),
		record: saved(base),
		reason: /older than the history's base/,
	},
	{
		name: "a published schema was changed without advancing its version",
		code: defineTable("deliveries", { version: 3, columns: { id: str(), attempts: str() }, key: ["id"] }),
		record: saved(base),
		reason: /recorded with another definition/,
	},
	{
		name: "a migrating record names a version with no data step",
		code: indexed,
		record: saved(indexed, "migrating"),
		reason: /no data step to resume/,
	},
])("refuses an unsafe migration when $name", ({ code, record, reason }) => {
	const before = structuredClone(record);
	expect(() => planTable(code, record, "delivery data")).toThrow(reason);
	expect(record).toEqual(before);
});

test("a JSON cell's schema is part of its versioned table identity", () => {
	const definition = (column: "destination" | "recipient") =>
		defineTable("delivery_metadata", {
			version: 1,
			columns: { id: str(), metadata: json(obj({ [column]: str() }), { version: 1 }) },
			key: ["id"],
		});
	const record = saved(definition("destination"));
	expect(() => planTable(definition("recipient"), record, "delivery metadata")).toThrow(
		/recorded with another definition/,
	);
});
