import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bool, int, obj, str } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { OwnerTable, StoreOwnerTables } from "../src/store/adapter.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { json } from "../src/store/json-column.ts";
import { ObjectsStore, openStore } from "../src/store/store.ts";
import { defineTable } from "../src/store/table.ts";

test("an owner adapter reads version-one JSON cells and rejects scalar or unknown column readers", () => {
	const table = new OwnerTable(
		defineTable("notes", {
			version: 1,
			columns: { id: str(), value: json(obj({ count: int() }), { version: 1 }) },
			key: ["id"],
		}),
		"adapter:notes",
	);
	const read = table.reader("value");
	expect(read('{"count":3}', 1, context)).toEqual({ count: 3 });
	expect(read("[1,true,null]", 1, context)).toEqual([1, true, null]);
	expect(() => read("{", 1, context)).toThrow(SyntaxError);
	expect(table.jsonVersion("value")).toBe(1);
	for (const name of ["id", "missing"])
		for (const operation of [() => table.reader(name), () => table.jsonVersion(name)]) expect(operation).toThrow();
});

test("an owner adapter migrates older JSON cells and retains a migration's original cause", () => {
	const cause = new Error("Cannot migrate this cell");
	const table = new OwnerTable(
		defineTable("notes", {
			version: 1,
			columns: {
				id: str(),
				value: json(obj({ count: int() }), {
					version: 2,
					migrate(old, from) {
						expect(from).toBe(1);
						if (typeof old !== "number") throw cause;
						return { count: old };
					},
				}),
			},
			key: ["id"],
		}),
		"adapter:notes",
	);
	const read = table.reader("value");
	expect(table.jsonVersion("value")).toBe(2);
	expect(read("4", 1, context)).toEqual({ count: 4 });
	expect(read('{"count":5}', 2, context)).toEqual({ count: 5 });
	expect(() => read('"broken"', 1, context)).toThrow(expect.objectContaining({ code: "unavailable", cause }));
	expect(() => read('{"count":9}', 3, context)).toThrow(expect.objectContaining({ code: "unavailable" }));
});

test.each(["asc", "desc"] as const)(
	"an owner adapter selects decoded SQLite rows in %s order with a bound limit",
	async (direction) => {
		const db = await openNodeSqliteDatabase(":memory:"),
			store = await openStore(sqliteBackend(db), context);
		if (!(store instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
		const claimant = { label: "adapter" },
			owner = new StoreOwnerTables(store, "adapter", claimant);
		const table = owner.declare(
			defineTable("notes", {
				version: 1,
				columns: { id: str(), visible: bool(), value: json(obj({ count: int() }), { version: 1 }) },
				key: ["id"],
			}),
		);
		try {
			await owner.prepare(context);
			for (const [id, visible, count] of [
				["a", true, 1],
				["b", false, 2],
				["c", true, 3],
			] as const)
				await store.commit(
					[
						{
							order: "write",
							async apply(step) {
								return [await table.put(step, table.encode({ id, visible, value: { count } }))];
							},
						},
					],
					{ admit: () => true, adopt() {} },
					context,
				);
			const order = { columns: ["id"], direction };
			expect(await table.select(db, { eq: ["visible", true] }, order, 1, context)).toEqual([
				direction === "asc"
					? { id: "a", visible: true, value: { count: 1 } }
					: { id: "c", visible: true, value: { count: 3 } },
			]);
			expect(await table.select(db, { eq: ["id", "absent"] }, order, 10, context)).toEqual([]);
			expect(await table.get(db, ["b"], context)).toEqual({ id: "b", visible: false, value: { count: 2 } });
			expect(await table.get(db, ["absent"], context)).toBeUndefined();
		} finally {
			store.claims.release(claimant);
			await store.close(context);
		}
	},
);
