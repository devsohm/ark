import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { expect, test } from "vitest";
import { Submissions } from "../src/conversations/submissions.ts";
import { SessionImpl } from "../src/session/session.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import { SqliteStorage } from "../src/storage/sqlite/storage.ts";
import type { SubmissionId } from "../src/types.ts";

const modes = () => ({ steeringMode: "all", followUpMode: "all" }) as const;

test.each(["status", "wait"] as const)("submission %s refuses a reserved ID that has no record", async (operation) => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage),
		submissions = new Submissions(
			session,
			() => 0,
			modes,
			() => {},
		);
	try {
		const id = await storage.mintId<SubmissionId>();
		await expect(submissions[operation](id, context)).rejects.toThrow(`Submission ${id} does not exist`);
		expect(await submissions.get(id, context)).toBeUndefined();
	} finally {
		await session.close(context);
	}
});

test("a loaded handle reports a missing persisted record and leaves other submissions intact", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-submission-")),
		filename = join(directory, "session.sqlite");
	try {
		const writer = new SessionImpl(await SqliteStorage.open(await openNodeSqliteDatabase(filename)));
		const [removed, kept] = await writer.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			return [
				await tx.createSubmission({ type: "input", status: "queued", conversationId: conversation.id }),
				await tx.createSubmission({ type: "input", status: "queued", conversationId: conversation.id }),
			];
		}, context);
		await writer.close(context);
		if (!removed || !kept) throw new Error("The fixture must store both submissions");
		const database = await openNodeSqliteDatabase(filename),
			session = new SessionImpl(await SqliteStorage.open(database)),
			submissions = new Submissions(
				session,
				() => 0,
				modes,
				() => {},
			);
		try {
			const handle = await submissions.get(removed.id, context);
			if (!handle) throw new Error("The stored submission has no handle");
			await database.run("DELETE FROM submissions WHERE id = ?", removed.id);
			await expect(handle.abort(context)).rejects.toThrow(`Submission ${removed.id} does not exist`);
			expect(await submissions.get(removed.id, context)).toBeUndefined();
			expect(await submissions.status(kept.id, context)).toEqual(kept);
		} finally {
			await session.close(context);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
