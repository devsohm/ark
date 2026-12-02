import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	defineDoc,
	defineTask,
	MemoryStorage,
	type SubmissionId,
	type TaskId,
	type TaskRecord as GenericTaskRecord,
} from "../src/index.ts";

import type { JsonValue } from "@ark/core/json";
import { SessionImpl } from "../src/session/session.ts";
import type { Transaction } from "../src/session/transaction.ts";
type TaskRecord = GenericTaskRecord<JsonValue, JsonValue, JsonValue>;

const Work = defineTask<null, { phase: "run" }, null>({
	name: "transaction-boundaries",
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: { run: async () => {} },
	abort: async () => {},
});
const Progress = defineDoc({
	kind: "transaction-progress",
	version: 1,
	scope: "task",
	checkpointWhen: () => false,
	initial: () => ({ value: 0 }),
});
const Shared = defineDoc({
	kind: "transaction-shared",
	version: 1,
	scope: "session",
	checkpointWhen: () => false,
	initial: () => ({ value: 0 }),
});

async function fixture() {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	const ids = await session.commitWith(async (tx) => {
		const first = await tx.createConversation({ ownership: { kind: "ownerless" } });
		const second = await tx.createConversation({ ownership: { kind: "ownerless" } });
		const taskId = await tx.createTask(Work, null, { conversationId: first.id, ownership: { kind: "conversation" } });
		return { first: first.id, second: second.id, taskId };
	}, context);
	return { session, storage, ...ids };
}
function terminal(record: TaskRecord): TaskRecord {
	return { ...record, memos: undefined, state: { status: "terminal", outcome: { status: "completed", result: null } } };
}

test.each([false, true])(
	"task trace aggregation keeps the first submission as its parent (stored=%s)",
	async (stored) => {
		const { session, storage, first } = await fixture();
		const parent = { traceparent: "first-input" },
			linked = { traceparent: "related-input" };
		try {
			for (const traced of [false, true]) {
				const submissions = async (tx: Transaction) => [
					(
						await tx.createSubmission({
							conversationId: first,
							type: "input",
							status: "queued",
							...(traced ? { trace: parent } : {}),
						})
					).id,
					(await tx.createSubmission({ conversationId: first, type: "input", status: "queued", trace: linked })).id,
					(await tx.createSubmission({ conversationId: first, type: "input", status: "queued" })).id,
				];
				const saved = stored ? await session.commitWith(submissions, context) : undefined;
				const task = await session.commitWith(
					async (tx) =>
						tx.createTask(Work, null, {
							conversationId: first,
							ownership: { kind: "conversation" },
							submissionIds: saved ?? (await submissions(tx)),
						}),
					context,
				);
				const savedTask = await storage.task(task, context);
				expect(savedTask?.trace).toEqual(traced ? parent : undefined);
				expect(savedTask?.links).toEqual([linked]);
			}
		} finally {
			await session.close(context);
		}
	},
);

test("a settlement for an unknown submission rolls back neighboring writes", async () => {
	const { session, storage, first } = await fixture();
	const missing = await storage.mintId<SubmissionId>();
	try {
		await expect(
			session.commitWith(async (tx) => {
				await tx.appendEntry(first, { kind: "must-roll-back" });
				tx.settleSubmission(missing, { status: "unanswered", reason: "missing" });
			}, context),
		).rejects.toThrow(`Submission ${missing} does not exist`);
		expect((await storage.scanEntries({ conversationId: first }, 10, undefined, context)).items).toEqual([]);
	} finally {
		await session.close(context);
	}
});

test("settling the same submission repeatedly preserves the first result within and across commits", async () => {
	const { session, storage, first } = await fixture();
	try {
		const submission = await session.commitWith(
			(tx) => tx.createSubmission({ conversationId: first, type: "input", status: "queued" }),
			context,
		);
		await session.commitWith((tx) => {
			tx.settleSubmission(submission.id, { status: "unanswered", reason: "first", detail: { attempt: 1 } });
			tx.settleSubmission(submission.id, { status: "unanswered", reason: "duplicate" });
		}, context);
		const settled = await storage.submission(submission.id, context);
		expect(settled).toMatchObject({ status: "unanswered", reason: "first", detail: { attempt: 1 } });
		await session.commitWith(
			(tx) => tx.settleSubmission(submission.id, { status: "unanswered", reason: "late duplicate" }),
			context,
		);
		expect(await storage.submission(submission.id, context)).toEqual(settled);
	} finally {
		await session.close(context);
	}
});

test("an already placed submission cannot be attached to a different entry", async () => {
	const { session, storage, first } = await fixture();
	try {
		const submission = await session.commitWith(
			(tx) => tx.createSubmission({ conversationId: first, type: "input", status: "queued" }),
			context,
		);
		const entry = await session.commitWith((tx) => tx.appendEntry(first, { kind: "input" }), context);
		await session.commitWith((tx) => tx.placeSubmission(submission.id, entry.id), context);
		await expect(
			session.commitWith(async (tx) => {
				const replacement = await tx.appendEntry(first, { kind: "replacement" });
				tx.placeSubmission(submission.id, replacement.id);
			}, context),
		).rejects.toThrow(`Submission ${submission.id} is not queued`);
		expect(await storage.submission(submission.id, context)).toMatchObject({ status: "placed", entry: entry.id });
		expect((await storage.scanEntries({ conversationId: first }, 10, undefined, context)).items).toEqual([entry]);
	} finally {
		await session.close(context);
	}
});

test.each([false, true])("a task cannot move between conversations, staged twice=%s", async (twice) => {
	const { session, storage, first, second, taskId } = await fixture();
	try {
		const original = await storage.task(taskId, context);
		if (!original) throw new Error("Missing task");
		await expect(
			session.commitWith(async (tx) => {
				const record = await tx.task(taskId);
				if (!record) throw new Error("Missing task");
				if (twice) tx.setTask({ ...record, state: { status: "running", checkpoint: { phase: "run" } } });
				tx.setTask({ ...record, conversationId: second });
			}, context),
		).rejects.toThrow("cannot change conversations");
		expect(await storage.task(taskId, context)).toEqual(original);
		expect((await storage.task(taskId, context))?.conversationId).toBe(first);
	} finally {
		await session.close(context);
	}
});

test("a terminal task candidate cannot be replaced or given new document state", async () => {
	const { session, storage, taskId } = await fixture();
	try {
		await expect(
			session.commitWith(async (tx) => {
				const record = await tx.task(taskId);
				if (!record) throw new Error("Missing task");
				tx.setTask(terminal(record));
				tx.setTask(record);
			}, context),
		).rejects.toThrow("terminal candidate");
		await expect(
			session.commitWith(async (tx) => {
				const record = await tx.task(taskId);
				if (!record) throw new Error("Missing task");
				tx.setTask(terminal(record));
				await tx.doc(Progress, taskId);
			}, context),
		).rejects.toThrow("is terminal");
		expect((await storage.task(taskId, context))?.state.status).toBe("pending");
		await session.commitWith(async (tx) => {
			const record = await tx.task(taskId);
			if (!record) throw new Error("Missing task");
			tx.setTask(terminal(record));
		}, context);
		await expect(
			session.commitWith(async (tx) => {
				const record = await tx.task(taskId);
				if (!record) throw new Error("Missing task");
				tx.setTask({ ...record, state: { status: "pending", checkpoint: { phase: "run" } } });
			}, context),
		).rejects.toThrow("already terminal");
		await expect(session.commitWith((tx) => tx.doc(Progress, taskId), context)).rejects.toThrow("is terminal");
		expect((await storage.task(taskId, context))?.state.status).toBe("terminal");
	} finally {
		await session.close(context);
	}
});

test("replacing a task that was never stored rolls back every write in that transaction", async () => {
	const { session, storage, first, taskId } = await fixture();
	const missing = await storage.mintId<TaskId<JsonValue>>();
	try {
		const existing = await storage.task(taskId, context);
		if (!existing) throw new Error("The fixture task was not stored");
		await expect(
			session.commitWith(async (tx) => {
				await tx.appendEntry(first, { kind: "uncommitted-task-replacement" });
				tx.setTask({ ...existing, id: missing });
			}, context),
		).rejects.toThrow(`Task ${missing} does not exist`);
		expect(await storage.task(missing, context)).toBeUndefined();
		expect(await storage.task(taskId, context)).toEqual(existing);
		expect((await storage.scanEntries({ conversationId: first }, 10, undefined, context)).items).toEqual([]);
	} finally {
		await session.close(context);
	}
});

test.each(["terminal", "completing", "abort-marked"] as const)(
	"new work cannot outlive its %s owner candidate",
	async (status) => {
		const { session, storage, taskId } = await fixture();
		const own = (record: TaskRecord): TaskRecord =>
			status === "abort-marked"
				? { ...record, abortRequested: true }
				: { ...record, memos: undefined, state: { status, outcome: { status: "completed", result: null } } };
		try {
			for (const create of [
				(tx: Transaction) => tx.createConversation({ ownership: { kind: "task", taskId } }),
				(tx: Transaction) => tx.createTask(Work, null, { ownership: { kind: "task", taskId } }),
			]) {
				await expect(
					session.commitWith(async (tx) => {
						const record = await tx.task(taskId);
						if (!record) throw new Error("Missing task");
						await create(tx);
						tx.setTask(own(record));
					}, context),
				).rejects.toThrow(status === "abort-marked" ? "abort-marked" : `is ${status}`);
				expect((await storage.task(taskId, context))?.state.status).toBe("pending");
			}
		} finally {
			await session.close(context);
		}
	},
);

test("a commit rejects forgotten asynchronous document work without publishing a partial result", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	class DelayedStorage extends MemoryStorage {
		override async findDocument(...args: Parameters<MemoryStorage["findDocument"]>) {
			entered.resolve();
			await release.promise;
			return super.findDocument(...args);
		}
	}
	const storage = new DelayedStorage(),
		session = new SessionImpl(storage);
	try {
		const committing = session.commitWith((tx) => {
			void tx.doc(Shared).catch(() => {});
		}, context);
		const rejected = expect(committing).rejects.toThrow("settled before its pending Tx operations");
		await entered.promise;
		release.resolve();
		await rejected;
		expect(await session.snapshot(Shared, context)).toBeUndefined();
		await session.commitWith(async (tx) => {
			(await tx.doc(Shared)).value = 7;
		}, context);
		expect(await session.snapshot(Shared, context)).toEqual({ value: 7 });
	} finally {
		release.resolve();
		await session.close(context);
	}
});
