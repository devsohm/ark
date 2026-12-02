import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openStore, sqliteBackend, StoreOwnerTables } from "@ark/core/store";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { expect, test } from "vitest";
import { ObjectsStore } from "../../core/src/store/store.ts";
import { StoreStorage } from "../src/storage/store/index.ts";
import { TasksV1, SubmissionsV1 } from "../src/storage/store/tables.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { idFromNumber } from "../src/identifiers.ts";
import {
	ROOT_CONVERSATION_ID,
	type DocumentId,
	type SubmissionId,
	type TaskId,
	type TaskRecord,
	type SubmissionRecord,
} from "../src/types.ts";

test("shared Store upgrades legacy table rows and preserves missing request IDs", async () => {
	const db = await openNodeSqliteDatabase(":memory:");
	const store = await openStore(sqliteBackend(db), context);
	if (!(store instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
	const claimant = { label: "legacy table writer" };
	const declared = new StoreOwnerTables(store, "agent", claimant);
	const tasks = declared.declare(TasksV1),
		submissions = declared.declare(SubmissionsV1);
	const task: TaskRecord<null, { phase: string }, null> = {
		id: idFromNumber<TaskId<null>>(2),
		conversationId: ROOT_CONVERSATION_ID,
		kind: '"task',
		version: 1,
		input: null,
		background: false,
		abortRequested: false,
		state: { status: "pending", checkpoint: { phase: "run" } },
	};
	const submission: SubmissionRecord = {
		id: idFromNumber<SubmissionId>(3),
		conversationId: ROOT_CONVERSATION_ID,
		requestId: '"request',
		type: "input",
		status: "queued",
	};
	const unkeyed: SubmissionRecord = { ...submission, id: idFromNumber<SubmissionId>(4), requestId: undefined };
	try {
		await declared.prepare(context);
		await store.commit(
			[
				{
					order: "write",
					async apply(step) {
						return [
							await submissions.put(
								step,
								submissions.encode({
									id: unkeyed.id,
									conversation_id: unkeyed.conversationId,
									request_id: "",
									status: "queued",
									record: unkeyed,
								}),
							),
							await tasks.put(
								step,
								tasks.encode({
									id: task.id,
									conversation_id: task.conversationId,
									kind: JSON.stringify(task.kind),
									status: "pending",
									abort_requested: 0,
									background: 0,
									record: task,
								}),
							),
							await submissions.put(
								step,
								submissions.encode({
									id: submission.id,
									conversation_id: submission.conversationId,
									request_id: JSON.stringify(submission.requestId),
									status: "queued",
									record: submission,
								}),
							),
						];
					},
				},
			],
			{ admit: () => true, adopt() {} },
			context,
		);
		store.claims.release(claimant);
		const storage = await StoreStorage.open(store, "agent", context);
		try {
			expect(await storage.task(task.id, context)).toEqual(task);
			expect(await storage.submission(unkeyed.id, context)).toEqual(JSON.parse(JSON.stringify(unkeyed)));
			expect((await storage.scanTasks({ kind: task.kind }, 5, undefined, context)).items).toEqual([task]);
			expect(await storage.submissionByRequest(ROOT_CONVERSATION_ID, submission.requestId!, context)).toEqual(
				submission,
			);
			expect(await tasks.get(db, [task.id], context)).toMatchObject({ kind: task.kind });
		} finally {
			await storage.close(context);
		}
	} finally {
		store.claims.release(claimant);
		await store.close(context);
	}
});

test.each([false, true])(
	"shared Store rewrites legacy document addresses without a commit, or refuses all rewrites: invalid=%s",
	async (invalid) => {
		const db = await openNodeSqliteDatabase(":memory:");
		const store = await openStore(sqliteBackend(db), context);
		if (!(store instanceof ObjectsStore)) throw new Error("Expected the built-in Store");
		const storage = await StoreStorage.open(store, "agent", context);
		const first = await storage.mintId<DocumentId>(),
			second = await storage.mintId<DocumentId>();
		try {
			await commitWrites(
				storage,
				[first, second].map((id) => ({
					type: "document.create",
					record: { id, kind: '"notes', key: String(id), scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { id } },
				})),
				context,
			);
			await storage.close(context);
			await store.maintain(async (executor) => {
				await executor.run("UPDATE objects_documents SET kind = json_quote(kind), key = json_quote(key)");
				if (invalid) {
					const row = await executor.get<{ meta: string }>("SELECT meta FROM objects_documents WHERE id = ?", second);
					const record = JSON.parse(row!.meta);
					await executor.run(
						"UPDATE objects_documents SET meta = ? WHERE id = ?",
						JSON.stringify({ ...record, kind: "bad\ud800" }),
						second,
					);
				}
			});
			const seq = store.lastSeq;
			const encoded = await db.all("SELECT id,kind,key FROM objects_documents ORDER BY id");
			if (invalid) {
				for (let attempt = 0; attempt < 2; attempt++)
					await expect(StoreStorage.open(store, "agent", context)).rejects.toThrow(/cannot be migrated/);
				expect(await db.all("SELECT id,kind,key FROM objects_documents ORDER BY id")).toEqual(encoded);
			} else {
				for (let attempt = 0; attempt < 2; attempt++) {
					const reopened = await StoreStorage.open(store, "agent", context);
					try {
						expect(
							(
								await reopened.findDocument(
									{ kind: '"notes', key: String(first), scope: { kind: "session" } },
									"current",
									context,
								)
							)?.id,
						).toBe(first);
					} finally {
						await reopened.close(context);
					}
				}
			}
			expect(store.lastSeq).toBe(seq);
		} finally {
			await storage.close(context);
			await store.close(context);
		}
	},
);
