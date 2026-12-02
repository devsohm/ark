import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { sqliteBackend } from "../src/store/backend.ts";
import { createDocument } from "../src/store/engine.ts";
import { ObjectsStore, openStore } from "../src/store/store.ts";

test("a failed archive read releases its lock, seals the failed store and preserves committed documents", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-export-read-")),
		path = join(directory, "store.sqlite"),
		database = await openNodeSqliteDatabase(path),
		store = await openStore(sqliteBackend(database), context),
		failure = new Error("Archive database read unavailable"),
		read = database.all.bind(database);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
	const document = createDocument(
		{ owner: "archive-errors", namespace: "notes", kind: "value", key: "before" },
		{ version: 1, fingerprint: "v1", value: { text: "retained" } },
		JSON.stringify({ text: "retained" }),
	);
	await store.commit([document], { admit: () => true, adopt() {} }, context);
	const iterator = store.export(context);
	try {
		expect((await iterator.next()).value).toMatchObject({ kind: "manifest", lastSeq: 1 });
		database.all = async () => {
			throw failure;
		};
		await expect(iterator.next()).rejects.toMatchObject({
			code: "unavailable",
			reason: "storage_failed",
			cause: failure,
		});
		expect(await iterator.next()).toEqual({ done: true, value: undefined });
		database.all = read;
		await expect(store.commit([], { admit: () => true, adopt() {} }, context)).rejects.toMatchObject({
			reason: "storage_failed",
			cause: failure,
		});
		await store.close(context);
		const reopened = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
		try {
			const archive = [];
			for await (const part of reopened.export(context)) archive.push(part);
			expect(archive).toContainEqual(
				expect.objectContaining({
					kind: "document.create",
					record: expect.objectContaining({ key: "before" }),
				}),
			);
			expect(archive).toContainEqual(
				expect.objectContaining({
					kind: "document.revision",
					content: { kind: "base", version: 1, value: { text: "retained" } },
				}),
			);
		} finally {
			await reopened.close(context);
		}
	} finally {
		database.all = read;
		await iterator.return?.();
		await store.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
