import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { createDocument } from "../src/store/engine.ts";
import { ObjectsStore, openStore } from "../src/store/store.ts";

test("the store barrier waits for adoption and refusal and does not wait for later commits", async () => {
	const db = await openNodeSqliteDatabase(":memory:"),
		store = await openStore(sqliteBackend(db), context);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the built-in store");
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		events: string[] = [];
	const transaction = db.transaction.bind(db);
	let once = true;
	db.transaction = async (work) => {
		if (once) {
			once = false;
			entered.resolve();
			await release.promise;
		}
		return transaction(work);
	};
	const write = (key: string, admitted = true) =>
		store.commit(
			[
				createDocument(
					{ namespace: "barrier", owner: "test", kind: "value", key },
					{ version: 1, fingerprint: "value", value: { key } },
					"{}",
				),
			],
			{
				admit: () => admitted,
				adopt: () => {
					events.push(key);
				},
			},
			context,
		);
	try {
		const before = store.settled();
		const first = write("first");
		await entered.promise;
		await before;
		const second = write("second"),
			refused = expect(write("refused", false)).rejects.toMatchObject({ code: "released" });
		const barrier = store.settled().then(() => {
			events.push("settled");
		});
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(events).toEqual([]);
		release.resolve();
		await barrier;
		await Promise.all([first, second, refused]);
		expect(events).toEqual(["first", "second", "settled"]);
		await store.close(context);
		await expect(store.settled()).resolves.toBeUndefined();
	} finally {
		release.resolve();
		await store.close(context);
	}
});
