import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { createDocument } from "../src/store/engine.ts";
import { openStore } from "../src/store/store.ts";

it("persists outbox switches and starts a new history after reenabling", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-outbox-mode-"));
	const file = join(directory, "store.db");
	let store = await openStore(sqliteBackend(await openNodeSqliteDatabase(file)), context);
	const commit = (key: string) =>
		store.commit(
			[
				createDocument(
					{ namespace: "modes", owner: "test", kind: "note", key },
					{ version: 1, fingerprint: "note", value: { key } },
					"{}",
				),
			],
			{ admit: () => true, adopt() {} },
			context,
		);
	try {
		await store.setOutbox(false, context);
		expect(store.outbox).toBeUndefined();
		await store.setOutbox(true, context);
		await store.setOutbox(true, context);
		await commit("first");
		expect(await store.outbox!.read(0, 10, context)).toHaveLength(1);
		await store.close(context);
		store = await openStore(sqliteBackend(await openNodeSqliteDatabase(file)), context);
		expect(store.outbox).toBeDefined();
		await store.setOutbox(false, context);
		await commit("unlogged");
		const floor = store.lastSeq;
		await store.setOutbox(true, context);
		expect(store.outbox!.floor).toBe(floor);
		await commit("last");
		expect((await store.outbox!.read(floor, 10, context)).map((commit) => commit.seq)).toEqual([store.lastSeq]);
		await store.close(context);
		await expect(store.setOutbox(false, context)).rejects.toThrow();
	} finally {
		await store.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

it("does not publish an outbox when its settings transaction fails", async () => {
	const database = await openNodeSqliteDatabase(":memory:");
	const store = await openStore(sqliteBackend(database), context);
	const transaction = database.transaction;
	database.transaction = async () => {
		throw new Error("storage unavailable");
	};
	try {
		await expect(store.setOutbox(true, context)).rejects.toMatchObject({
			code: "unavailable",
			reason: "storage_failed",
		});
		expect(store.outbox).toBeUndefined();
	} finally {
		database.transaction = transaction;
		await store.close(context);
	}
});
