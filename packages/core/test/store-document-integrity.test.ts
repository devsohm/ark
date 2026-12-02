import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { changeDocument, createDocument, listDocuments, loadContent, retireDocument } from "../src/store/engine.ts";
import { applyStoreSchema, TABLES } from "../src/store/schema.ts";
import { ObjectsStore, openStore } from "../src/store/store.ts";

test("document scans isolate owners and namespaces and page current or historical kinds", async () => {
	const database = await openNodeSqliteDatabase(":memory:");
	try {
		await applyStoreSchema(database);
		for (const [id, owner, namespace, kind, key, created, retired] of [
			[2, "one", "docs", "note", "a", 1, 3],
			[3, "one", "docs", "note", "a", 3, null],
			[4, "one", "docs", "note", "b", 2, null],
			[5, "one", "docs", "log", "a", 2, null],
			[6, "two", "docs", "note", "a", 1, null],
			[7, "one", "other", "note", "a", 1, null],
			[8, "one", "docs", "note", "c", 5, null],
		] as const)
			await database.run(
				`INSERT INTO ${TABLES.documents} (id, owner, namespace, kind, key, history, created_at, retired_at, meta, host, revision, version, fingerprint) VALUES (?, ?, ?, ?, ?, 'rewindable', ?, ?, NULL, NULL, 1, 1, 'settings')`,
				id,
				owner,
				namespace,
				kind,
				key,
				created,
				retired,
			);
		for (const [at, kind, after, limit, expected] of [
			["current", undefined, 0, 10, [3, 4, 5, 8]],
			["current", "note", 0, 10, [3, 4, 8]],
			[2, undefined, 0, 10, [2, 4, 5]],
			[2, "note", 0, 10, [2, 4]],
			[3, "note", 0, 10, [3, 4]],
			["current", "note", 3, 1, [4]],
			[2, undefined, 2, 1, [4]],
			["current", "absent", 0, 10, []],
		] as const) {
			const records = await listDocuments(database, { owner: "one", namespace: "docs", kind }, at, after, limit);
			expect(records.map((record) => record.id)).toEqual(expected);
		}
		expect(await listDocuments(database, { owner: "one", namespace: "docs", kind: "note" }, 1, 0, 10)).toEqual([
			{
				id: 2,
				owner: "one",
				namespace: "docs",
				kind: "note",
				key: "a",
				history: "rewindable",
				createdAt: 1,
				retiredAt: 3,
				revision: 1,
				version: 1,
				fingerprint: "settings",
			},
		]);
	} finally {
		await database.close();
	}
});

test.each(["overflow", "stale retirement"] as const)(
	"a document's %s rolls back without changing its content",
	async (failure) => {
		const database = await openNodeSqliteDatabase(":memory:"),
			store = await openStore(sqliteBackend(database), context);
		if (!(store instanceof ObjectsStore)) throw new Error("Expected the SQLite-backed Store");
		let id = 0;
		try {
			await store.commit(
				[
					createDocument(
						{ owner: "one", namespace: "docs", kind: "settings" },
						{ version: 1, fingerprint: "settings", value: { count: 1 } },
						JSON.stringify({ count: 1 }),
						(value) => {
							id = value;
						},
					),
				],
				{ admit: () => true, adopt() {} },
				context,
			);
			const write =
				failure === "overflow"
					? changeDocument(
							id,
							Number.MAX_SAFE_INTEGER,
							{ kind: "delta", version: 1, ops: [["s", ["count"], 9]] },
							'[["s",["count"],9]]',
						)
					: retireDocument(id, 2);
			await expect(store.commit([write], { admit: () => true, adopt() {} }, context)).rejects.toThrow(
				failure === "overflow" ? "no revision past the safe range" : "not live at revision",
			);
			expect(store.lastSeq).toBe(1);
			expect(await loadContent(database, id, "current")).toEqual({
				value: { count: 1 },
				version: 1,
				deltasSinceBase: 0,
			});
		} finally {
			await store.close(context);
		}
	},
);

test.each(["missing base", "crossed version"] as const)("document history reports a persisted %s", async (failure) => {
	const database = await openNodeSqliteDatabase(":memory:");
	try {
		await applyStoreSchema(database);
		if (failure === "crossed version") {
			await database.run(`INSERT INTO ${TABLES.revisions} VALUES (2, 1, 'base', 1, '{"count":1}')`);
			await database.run(`INSERT INTO ${TABLES.revisions} VALUES (2, 2, 'delta', 2, '[]')`);
		}
		await expect(loadContent(database, 2, "current")).rejects.toThrow(
			failure === "missing base" ? "no base" : "a delta crosses a version",
		);
	} finally {
		await database.close();
	}
});
