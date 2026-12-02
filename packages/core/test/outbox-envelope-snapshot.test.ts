import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";
import { applyBatch } from "@ark/core/store/apply-batch";
import { openStore } from "@ark/core/store";
import { sqliteBackend } from "@ark/core/store/backend";

test("outbox replay uses the envelope values it validated without rereading caller accessors", async () => {
	// Replay takes the concrete Store returned by this backend, behind openStore's opaque public type.
	const store = (await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context)) as Parameters<
		typeof applyBatch
	>[0];
	const reads = { seq: 0, nextId: 0, writes: 0 };
	const nextId = store.nextId;
	try {
		await applyBatch(
			store,
			[
				{
					get seq() {
						return ++reads.seq === 1 ? 1 : 2;
					},
					get nextId() {
						reads.nextId++;
						return nextId;
					},
					get writes() {
						reads.writes++;
						return [];
					},
				},
			],
			context,
		);
		expect(store.lastSeq).toBe(1);
		expect(store.nextId).toBe(nextId);
		expect(reads).toEqual({ seq: 1, nextId: 1, writes: 1 });
	} finally {
		await store.close(context);
	}
});
