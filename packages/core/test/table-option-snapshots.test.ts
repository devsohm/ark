import { expect, test } from "vitest";
import { int } from "@ark/core/contracts/schema";
import { str } from "@ark/core/contracts/schema";
import { defineColumns, defineTable } from "../src/store/index.ts";

test.each([true, false])("a table retains its first exposure option without rereading it: %s", (present) => {
	const columns = defineColumns("table-options.visible", { columns: { id: int() }, key: ["id"] });
	const unrelated = defineColumns("table-options.other", { columns: { name: str() }, key: ["name"] });
	const initial = present ? columns : undefined;
	let reads = 0;
	const table = defineTable("items", {
		version: 1,
		columns: columns.columns,
		key: ["id"],
		get exposes() {
			return ++reads === 1 ? initial : unrelated;
		},
	});
	expect(table.exposes).toBe(initial);
	expect(reads).toBe(1);
	expect(table.key).toEqual(["id"]);
	expect([...table.byName.keys()]).toEqual(["id"]);
	const plain = defineTable("plain", { version: 1, columns: columns.columns, key: ["id"], exposes: columns });
	expect(plain.exposes).toBe(columns);
});
