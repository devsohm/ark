import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { applyImmutable, diffRevisions, type Op } from "../src/json-changes/index.ts";
import { Claims } from "../src/store/claims.ts";
import { checkExposedOnce } from "../src/store/column-set.ts";
import { columnSql } from "../src/store/sql.ts";
import { compareText } from "../src/store/text.ts";
import { defineColumns, defineTable, openStore, sqliteBackend } from "../src/store/index.ts";
import { int, str } from "../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { createDocument, listDocumentKeys } from "../src/store/engine.ts";
import { TableChanges } from "../src/store/table-changes.ts";
import { TableHandle } from "../src/store/table-handle.ts";
import { StoreOwnerTables } from "../src/store/adapter.ts";
import { decodeCursor, query } from "../src/store/query.ts";
import { ColumnRef, eq, existsNode } from "../src/store/expression.ts";
import type { StagedWrite } from "../src/store/step.ts";

test("shared helper boundaries preserve immutable root appends and exact ordering", () => {
	const before = [1],
		ops: Op[] = [["p", [], 1, 0, [2]]];
	expect(applyImmutable(before, ops)).toEqual([1, 2]);
	expect(before).toEqual([1]);
	for (const a of [[false], [true, false], [], [false, false], [true, true, false]])
		for (const b of [[true], [false, true], [], [false], [true, false, true]])
			expect(applyImmutable(a, diffRevisions(a, b))).toEqual(b);
	const claims = new Claims(),
		claimant = { label: "one" };
	claims.table("rows", claimant);
	claims.table("rows", claimant);
	claims.release(claimant);
	expect(() => checkExposedOnce({ name: "plain" }, [], "table")).not.toThrow();
	const columns = defineColumns("boundary.columns", { columns: { id: int() }, key: ["id"] });
	expect(() => checkExposedOnce({ name: "exposed", exposes: columns }, [{ name: "other" }], "table")).not.toThrow();
	expect(columnSql("number", { type: "int", default: 2 }).join(" ")).toContain("DEFAULT 2");
	expect(columnSql("active", { type: "bool", default: false }).join(" ")).toContain("DEFAULT 0");
	expect(compareText("same", "same")).toBe(0);
	expect(compareText("ab", "a")).toBeGreaterThan(0);
	expect(compareText("a", "ab")).toBeLessThan(0);
	const table = defineTable("rows", { version: 1, columns: { id: int() }, key: ["id"] });
	for (const cursor of ["%", "/w==", btoa("{")])
		expect(() => decodeCursor(table, "rows", query(table).order, cursor)).toThrow("cursor");
	const joined = query(table).where((row) => existsNode(columns, { id: row.id }, { eq: ["id", 1] }));
	expect(joined.condition).toEqual({ exists: [columns.name, [["id", "id"]], { eq: ["id", 1] }] });
});

test("shared storage pages document keys and observes staged table changes without an application host", async () => {
	const db = await openNodeSqliteDatabase(":memory:"),
		store = await openStore(sqliteBackend(db), context),
		claimant = { label: "boundary" };
	const definition = defineTable("rows", { version: 1, columns: { id: int(), value: str() }, key: ["id"] }),
		owner = new StoreOwnerTables(store, "boundary", claimant),
		table = owner.declare(definition);
	const handle = new TableHandle(definition, table.sql.table, store, {
		label: "boundary",
		scope: {},
		assertLive() {},
		fail() {},
	});
	try {
		await owner.prepare(context);
		await store.commit(
			[
				createDocument(
					{ owner: "notes", namespace: "state", kind: "counter", key: "a" },
					{ version: 1, fingerprint: "v1", value: 1 },
					"1",
				),
				createDocument(
					{ owner: "notes", namespace: "state", kind: "counter", key: "b" },
					{ version: 1, fingerprint: "v1", value: 2 },
					"2",
				),
			],
			{ admit: () => true, adopt() {} },
			context,
		);
		expect(
			await store.read(
				(executor) => listDocumentKeys(executor, { owner: "notes", namespace: "state", kind: "counter" }, "a", 2),
				context,
			),
		).toEqual(["b"]);
		const staged: StagedWrite[] = [],
			changes = new TableChanges(handle, staged);
		changes.put({ id: 1, value: "first" });
		changes.update({ id: 1 }, { value: "updated" });
		expect(await changes.get({ id: 1 }, context)).toEqual({ id: 1, value: "updated" });
		changes.updateWhere(() => eq(new ColumnRef<number, "int">("id"), 1), { value: "bulk" });
		await expect(changes.get({ id: 1 }, context)).rejects.toMatchObject({ reason: "read_after_bulk" });
		expect(changes.changes()).toContainEqual({ table: table.sql.table, kind: "bulk", assigned: ["value"] });
		for (const limit of [0, -1, 1.5])
			await expect(handle.page(query(definition), limit, context)).rejects.toThrow("positive integer");
		const set = defineColumns("boundary.joined", { columns: { id: int() }, key: ["id"] });
		await expect(
			handle.page(
				query(definition).join(set, (row) => ({ id: row.id })),
				1,
				context,
			),
		).rejects.toThrow("joined query");
		store.claims.release(claimant);
		const claim = { label: "replay" };
		store.claims.documents("notes", "state", claim);
		await expect(
			store.replay(
				async () => {
					throw Error("Replay must remain unentered");
				},
				() => false,
			),
		).rejects.toThrow();
		store.claims.release(claim);
	} finally {
		store.claims.release(claimant);
		await store.close(context);
	}
});

test("host-column predicates accept a canonical persisted address key", async () => {
	const { host } = await import("../src/store/host-column.ts"),
		{ hostKind } = await import("../src/contracts/host-kind.ts");
	const Kind = hostKind("predicate.room", { id: str() }),
		columns = defineColumns("predicate.rooms", { columns: { room: host(Kind), id: int() }, key: ["room", "id"] });
	const table = defineTable("rooms", { version: 1, columns: columns.columns, key: ["room", "id"], exposes: columns });
	const q = query(table).whereNode(columns, { eq: ["room", Kind({ id: "a" }).key] });
	expect(q.condition).toEqual({ eq: ["room", "predicate.room|a"] });
});
