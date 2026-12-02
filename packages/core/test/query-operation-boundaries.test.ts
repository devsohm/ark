import { expect, test } from "vitest";
import { str } from "../src/contracts/index.ts";
import { defineColumns } from "../src/store/column-set.ts";
import { defineTable } from "../src/store/table.ts";
import { query } from "../src/store/query.ts";
import { ReadPlan } from "../src/store/read-plan.ts";
import { Reads } from "../src/store/reads.ts";
import { Step } from "../src/store/step.ts";
import { IdAllocator } from "../src/store/allocator.ts";
import { applyIndex } from "../src/store/table-writes.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { eq } from "../src/store/expression.ts";

test("a joined condition rejects a reference to a removed partner column", () => {
	const rows = defineTable("rows", { version: 1, columns: { id: str(), group: str() }, key: ["id"] });
	const old = defineColumns("joined.groups", { columns: { id: str(), label: str() }, key: ["id"] });
	const current = defineColumns(old.name, { columns: { id: str() }, key: ["id"] });
	const joined = query(rows).join(current, (row) => ({ id: row.group }));
	expect(() => joined.where(() => eq(old.refs.label, "removed"))).toThrow('no column "label"');
	expect(joined.where((_row, partner) => eq(partner.id, "present")).condition).toEqual({
		eq: ["joined.groups:id", "present"],
	});
});

test("a raw exists condition using an old outer column set is refused when its column was removed", () => {
	const old = defineColumns("boundary.rows", { columns: { id: str(), group: str() }, key: ["id"] });
	const current = defineColumns(old.name, { columns: { id: str() }, key: ["id"] });
	const rows = defineTable("rows", { version: 2, columns: current.columns, key: ["id"], exposes: current });
	const groups = defineColumns("boundary.groups", { columns: { id: str() }, key: ["id"] });
	const groupsTable = defineTable("groups", { version: 1, columns: groups.columns, key: ["id"], exposes: groups });
	const spec = query(rows).whereNode(old, { exists: [groups.name, [["id", "group"]], null] });
	const bindings = new Reads();
	bindings.bind(groups.name, { table: "groups", definition: groupsTable }, {});
	expect(() => new ReadPlan(spec, "rows", {}, "rows", bindings)).toThrow('no column "group"');
});

test("an index operation needs an admitted table record and executes no SQL on refusal", async () => {
	const db = await openNodeSqliteDatabase(":memory:");
	const step = new Step(db, 1, new IdAllocator(2), new Map());
	try {
		await expect(
			applyIndex(step, { kind: "index", table: "absent", name: "by_label", columns: ["label"] }),
		).rejects.toThrow("table absent: not in the store");
		expect(step.statements).toBe(0);
		expect(step.tables.size).toBe(0);
		expect(await db.all("SELECT name FROM sqlite_schema WHERE type = 'index'")).toEqual([]);
	} finally {
		await db.close();
	}
});
