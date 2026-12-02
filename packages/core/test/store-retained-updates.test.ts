import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../src/context/index.ts";
import { bool, opt, str, num } from "../src/contracts/index.ts";
import { defineTable, evolveTable, defineColumns, openStore, sqliteBackend } from "../src/store/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { createDocument } from "../src/store/engine.ts";
import { OwnerTable } from "../src/store/adapter.ts";

test("first-row statements bind no limit and multi-key reads retain request positions", async () => {
	const definition = defineTable("lookup", {
		version: 1,
		columns: { group: str(), id: str(), label: str() },
		key: ["group", "id"],
	});
	const table = new OwnerTable(definition, "lookup");
	const db = await openNodeSqliteDatabase(":memory:");
	try {
		await db.run('CREATE TABLE lookup ("group" TEXT, id TEXT, label TEXT, PRIMARY KEY ("group", id))');
		await db.run("INSERT INTO lookup VALUES ('a', '1', 'one'), ('a', '2', 'two'), ('b', '1', 'other')");
		const order = { columns: ["group", "id"], direction: "asc" as const };
		const first = table.prepareFirst(["label"], { eq: ["group", "a"] }, order);
		expect(await db.all(first, "a")).toEqual([{ label: "one" }]);
		for (const limit of [1, 2, 0]) {
			const statement = table.sql.select(undefined, order, undefined, limit, ["label"]);
			expect(await db.all(statement.sql, ...statement.params)).toHaveLength(limit);
		}
		const rows = await db.all(
			table.sql.getManyColumns(["label"]),
			JSON.stringify([
				["a", "2"],
				["missing", "1"],
				["a", "1"],
				["a", "2"],
			]),
		);
		expect(rows).toEqual([
			{ "~at": 0, label: "two" },
			{ "~at": 2, label: "one" },
			{ "~at": 3, label: "two" },
		]);
	} finally {
		await db.close();
	}
});

test("Boolean equality indexes are available on tables, column sets and evolved declarations", () => {
	const columns = { id: str(), active: bool() };
	const exposed = defineColumns("items", { columns, key: ["id"], indexes: { active: ["active", "id"] } });
	const table = defineTable("items", {
		version: 1,
		columns,
		key: ["id"],
		indexes: { active: ["active", "id"] },
		exposes: exposed,
	});
	expect([...table.indexes]).toEqual([["active", ["active", "id"]]]);
	expect(evolveTable(table, (edit) => edit.index("active_again", ["active"])).indexes.get("active_again")).toEqual([
		"active",
	]);
	expect(() =>
		defineColumns("not_indexable", {
			columns: { id: str(), value: num() },
			key: ["id"],
			// @ts-expect-error JavaScript callers still receive the runtime index validation error.
			indexes: { value: ["value"] },
		}),
	).toThrow("bool()");
});

test("a missing column named constructor uses its default instead of Object.prototype", () => {
	const table = defineTable("prototype_columns", {
		version: 1,
		columns: { id: str(), constructor: str({ default: "default constructor" }), toString: opt(str()) },
		key: ["id"],
	});
	const encoded = table.rows.put({ id: "one" }, 1);
	expect(encoded.row).toEqual({ id: "one", constructor: "default constructor" });
	expect(Object.hasOwn(encoded.row, "toString")).toBe(false);
});

test("a stale outbox handle cannot trim a replacement's newer history", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context, { outbox: true });
	const save = (key: string) =>
		store.commit(
			[
				createDocument(
					{ owner: "agent", namespace: "notes", kind: "note", key },
					{ version: 1, fingerprint: "note", value: { key } },
					"{}",
				),
			],
			{ admit: () => true, adopt() {} },
			context,
		);
	try {
		await save("first");
		const old = store.outbox!;
		await store.setOutbox(false, context);
		await store.setOutbox(true, context);
		const floor = store.outbox!.floor;
		await save("second");
		await old.trim(store.lastSeq, context);
		expect(store.outbox!.floor).toBe(floor);
		expect((await store.outbox!.read(floor, 10, context)).map((entry) => entry.seq)).toEqual([store.lastSeq]);
	} finally {
		await store.close(context);
	}
});

test("cancelling a queued outbox switch preserves the current outbox and its commits", async () => {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context, { outbox: true });
	const entered = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();
	const controller = new AbortController();
	const committing = store.commit(
		[
			{
				order: "write",
				async apply() {
					entered.resolve();
					await finish.promise;
					return [];
				},
			},
		],
		{ admit: () => true, adopt() {} },
		context,
	);
	try {
		await entered.promise;
		const old = store.outbox;
		const switching = store.setOutbox(false, withAbortSignal(controller.signal, context));
		const reason = new Error("caller left");
		const rejected = expect(switching).rejects.toBe(reason);
		controller.abort(reason);
		finish.resolve();
		await committing;
		await rejected;
		expect(store.outbox).toBe(old);
	} finally {
		finish.resolve();
		await committing;
		await store.close(context);
	}
});
