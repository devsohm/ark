import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { createDocument } from "../src/store/engine.ts";
import { ObjectsStore, openStore } from "../src/store/store.ts";

test("closing during an uncertain commit waits for settlement without publishing the commit", async () => {
	const database = await openNodeSqliteDatabase(":memory:"),
		store = await openStore(sqliteBackend(database), context),
		transact = database.transaction.bind(database),
		close = database.close.bind(database),
		committed = Promise.withResolvers<void>(),
		acknowledge = Promise.withResolvers<void>(),
		failure = new Error("Commit acknowledgement lost during close");
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
	let adoptions = 0,
		closes = 0;
	database.transaction = async (work) => {
		await transact(work);
		committed.resolve();
		await acknowledge.promise;
		throw failure;
	};
	database.close = async () => {
		closes++;
		await close();
	};
	try {
		const writing = store.commit(
			[
				createDocument(
					{ owner: "closing-commit", namespace: "notes", kind: "value" },
					{ version: 1, fingerprint: "v1", value: { text: "saved" } },
					JSON.stringify({ text: "saved" }),
				),
			],
			{ admit: () => true, adopt: () => adoptions++ },
			context,
		);
		const rejected = expect(writing).rejects.toMatchObject({ reason: "storage_failed", cause: failure });
		await committed.promise;
		const closing = store.close(context);
		expect(closes).toBe(0);
		acknowledge.resolve();
		await rejected;
		await closing;
		expect(adoptions).toBe(0);
		expect(closes).toBe(1);
		expect(() => store.mintId()).toThrow(expect.objectContaining({ code: "released", reason: "closed" }));
	} finally {
		acknowledge.resolve();
		database.transaction = transact;
		await store.close(context);
	}
});
