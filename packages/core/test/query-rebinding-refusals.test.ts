import { expect, test } from "vitest";
import { bool, int, str } from "../src/contracts/index.ts";
import { defineColumns } from "../src/store/column-set.ts";
import { defineTable } from "../src/store/table.ts";
import { query } from "../src/store/query.ts";
import { eq, exists } from "../src/store/expression.ts";
import { ReadPlan } from "../src/store/read-plan.ts";
import { Reads } from "../src/store/reads.ts";

test.each(["larger-key", "different-key", "missing-column", "different-column", "different-set"] as const)(
	"a preexisting query refuses a rebound %s and accepts its original schema",
	(kind) => {
		const original = defineColumns("boundary.groups", {
			columns: { id: str(), tag: str(), active: bool() },
			key: ["id"],
		});
		const items = defineTable("items", { version: 1, columns: { id: int(), group: str() }, key: ["id"] });
		const table = (() => {
			if (kind === "missing-column") {
				const columns = { id: str(), tag: str() };
				const changed = defineColumns(original.name, { columns, key: ["id"] });
				return defineTable("groups", { version: 2, columns, key: ["id"], exposes: changed });
			}
			if (kind === "different-column") {
				const columns = { id: str(), tag: str(), active: int() };
				const changed = defineColumns(original.name, { columns, key: ["id"] });
				return defineTable("groups", { version: 2, columns, key: ["id"], exposes: changed });
			}
			const columns = { id: str(), tag: str(), active: bool() };
			const key =
				kind === "larger-key"
					? (["id", "tag"] as const)
					: kind === "different-key"
						? (["tag"] as const)
						: (["id"] as const);
			const changed = defineColumns(kind === "different-set" ? "other.groups" : original.name, { columns, key });
			return defineTable("groups", { version: 2, columns, key, exposes: changed });
		})();
		const spec =
			kind === "missing-column" || kind === "different-column"
				? query(items).where((row) => exists(original, { id: row.group }, (group) => eq(group.active, true)))
				: query(items).join(original, (row) => ({ id: row.group }));
		const bindings = new Reads();
		const owner = {};
		bindings.bind(original.name, { table: "groups", definition: table }, owner);
		try {
			new ReadPlan(spec, "items", {}, "rows", bindings);
			throw new Error("Expected the old query to refuse the changed schema");
		} catch (error) {
			expect(error).toMatchObject(
				kind === "different-set" ? { code: "unavailable" } : { code: "invalid", reason: "args" },
			);
		}
		const restored = defineTable("groups", {
			version: 1,
			columns: original.columns,
			key: ["id"],
			exposes: original,
		});
		bindings.bind(original.name, { table: "groups", definition: restored }, owner);
		const plan = new ReadPlan(spec, "items", {}, "rows", bindings);
		expect(plan.select({ limit: 2 }).sql).toContain('"groups"');
		expect(plan.select({ limit: 2 }).params).toEqual(
			kind === "missing-column" || kind === "different-column" ? [1, 2] : [2],
		);
	},
);
