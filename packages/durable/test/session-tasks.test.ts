import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { describe, expect, it } from "vitest";
import { defineDoc, defineDocFamily, defineTask, MemoryStorage, type TaskId } from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

const Work = defineTask<null, { phase: "start" }, null>({
	name: "work",
	version: 1,
	initial: () => ({ phase: "start" }),
	phases: { start: async () => {} },
	abort: async () => {},
});
const Progress = defineDoc({
	checkpointWhen: () => false,
	kind: "progress",
	version: 1,
	scope: "task",
	initial: () => ({ count: 0 }),
});

describe("task creation transactions", () => {
	it("finishing a task after reopening retires an edited document and its untouched siblings once", async () => {
		const directory = await mkdtemp(join(tmpdir(), "ark-task-retirement-"));
		const path = join(directory, "session.sqlite");
		let session = new SessionImpl(await openNodeSqliteStorage(path));
		try {
			const other = defineDoc({
				kind: "retained-progress",
				version: 1,
				scope: "task",
				checkpointWhen: () => false,
				initial: () => ({ count: 0 }),
			});
			const { done, active } = await session.commit(async (tx) => {
				const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
				const options = { conversationId: conversation.id, ownership: { kind: "conversation" as const } };
				const done = await tx.createTask(Work, null, options);
				const active = await tx.createTask(Work, null, options);
				(await tx.doc(Progress, done)).count = 1;
				(await tx.doc(other, done)).count = 2;
				(await tx.doc(Progress, active)).count = 3;
				return { done, active };
			}, context);
			await session.close(context);
			const storage = await openNodeSqliteStorage(path);
			session = new SessionImpl(storage);
			await session.commitWith(async (tx) => {
				const task = await tx.task(done);
				if (!task) throw new Error("The task was not restored");
				(await tx.doc(Progress, done)).count = 99;
				tx.setTask({
					...task,
					memos: undefined,
					state: { status: "terminal", outcome: { status: "completed", result: null } },
				});
			}, context);
			expect(
				(await storage.scanDocuments({ scope: { kind: "task", taskId: done }, at: "current" }, 10, undefined, context))
					.items,
			).toEqual([]);
			expect(await session.snapshot(Progress, done, context)).toBeUndefined();
			expect(await session.snapshot(other, done, context)).toBeUndefined();
			expect(await session.snapshot(Progress, active, context)).toEqual({ count: 3 });
			expect((await storage.task(done, context))?.state).toEqual({
				status: "terminal",
				outcome: { status: "completed", result: null },
			});
		} finally {
			await session.close(context);
			await rm(directory, { recursive: true, force: true });
		}
	});
	it("captures conversation ownership before minting its identity", async () => {
		const session = new SessionImpl(new MemoryStorage());
		try {
			let reads = 0;
			await session.commit(async (tx) => {
				const pending = tx.createConversation({
					ownership: {
						get kind() {
							reads++;
							return "ownerless" as const;
						},
					},
				});
				expect(reads).toBe(1);
				expect(await pending).not.toHaveProperty("owner");
				expect(reads).toBe(1);
			}, context);
		} finally {
			await session.close(context);
		}
	});
	it("reads a child task's ownership option once", async () => {
		const storage = new MemoryStorage();
		const session = new SessionImpl(storage);
		try {
			let reads = 0;
			const { parent, child } = await session.commit(async (tx) => {
				const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
				const parent = await tx.createTask(Work, null, {
					ownership: { kind: "conversation" },
					conversationId: conversation.id,
				});
				const child = await tx.createTask(Work, null, {
					get ownership() {
						if (++reads > 1) throw new Error("Ownership was reread");
						return { kind: "task" as const, taskId: parent };
					},
				});
				return { parent, child };
			}, context);
			expect(reads).toBe(1);
			expect((await storage.task(child, context))?.owner).toBe(parent);
		} finally {
			await session.close(context);
		}
	});
	it("retires all documents of multiple settled tasks without retiring live work", async () => {
		const storage = new MemoryStorage();
		const session = new SessionImpl(storage);
		const Parts = defineDocFamily({
			checkpointWhen: () => false,
			kind: "parts",
			version: 1,
			scope: "task",
			family: true,
			initial: (count: number) => ({ count }),
		});
		try {
			const ids = await session.commit(async (tx) => {
				const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
				const ids: TaskId<null>[] = [];
				for (let index = 0; index < 3; index++) {
					const id = await tx.createTask(Work, null, {
						ownership: { kind: "conversation" },
						conversationId: conversation.id,
					});
					(await tx.doc(Progress, id)).count = index;
					ids.push(id);
				}
				for (let index = 0; index < 260; index++) await tx.doc(Parts, ids[0]!, String(index), index);
				return ids;
			}, context);
			await session.commitWith(async (tx) => {
				const records = await Promise.all(ids.slice(0, 2).map((id) => tx.task(id)));
				(await tx.doc(Parts, ids[0]!, "0", 0)).count = 999;
				(await tx.doc(Progress, ids[1]!)).count = 999;
				for (const record of records)
					tx.setTask({
						...record!,
						memos: undefined,
						state: { status: "terminal", outcome: { status: "completed", result: null } },
					});
			}, context);
			for (const id of ids.slice(0, 2)) {
				const documents = await storage.scanDocuments(
					{ scope: { kind: "task", taskId: id }, at: "current" },
					300,
					undefined,
					context,
				);
				expect(documents).toEqual({ items: [] });
				expect((await storage.task(id, context))?.state).toEqual({
					status: "terminal",
					outcome: { status: "completed", result: null },
				});
			}
			expect(await session.snapshot(Progress, ids[2]!, context)).toEqual({ count: 2 });
			expect((await storage.task(ids[2]!, context))?.state.status).toBe("pending");
		} finally {
			await session.close(context);
		}
	});
	it("creates a child and its document atomically with its owner", async () => {
		const storage = new MemoryStorage();
		const session = new SessionImpl(storage);
		const { parent, child, conversation } = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			const parent = await tx.createTask(Work, null, {
				ownership: { kind: "conversation" },
				conversationId: conversation.id,
			});
			const child = await tx.createTask(Work, null, { ownership: { kind: "task", taskId: parent } });
			(await tx.doc(Progress, child)).count = 3;
			return { parent, child, conversation };
		}, context);
		expect(await storage.task(child, context)).toEqual({
			id: child,
			owner: parent,
			conversationId: conversation.id,
			kind: "work",
			version: 1,
			input: null,
			background: false,
			abortRequested: false,
			state: { status: "pending", checkpoint: { phase: "start" } },
		});
		expect(await session.snapshot(Progress, child, context)).toEqual({ count: 3 });
		await session.close(context);
	});
	it("rejects child creation when its owner's final candidate is cancelled", async () => {
		const storage = new MemoryStorage();
		const session = new SessionImpl(storage);
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const parent = await session.commit(
			(tx) =>
				tx.createTask(Work, null, {
					ownership: { kind: "conversation" },
					conversationId: conversation.id,
				}),
			context,
		);
		let child: TaskId | undefined;
		await expect(
			session.commitWith(async (tx) => {
				const owner = (await tx.task(parent))!;
				child = await tx.createTask(Work, null, { ownership: { kind: "task", taskId: parent } });
				tx.setTask({ ...owner, abortRequested: true });
			}, context),
		).rejects.toThrow(`Task owner ${parent} is abort-marked`);
		expect(child).toBeDefined();
		expect(await storage.task(child!, context)).toBeUndefined();
		expect((await storage.task(parent, context))?.abortRequested).toBe(false);
		await session.close(context);
	});
	it("retires a newly created task's documents when the same commit finishes it", async () => {
		const storage = new MemoryStorage();
		const session = new SessionImpl(storage);
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const id = await session.commitWith(async (tx) => {
			const id = await tx.createTask(Work, null, {
				ownership: { kind: "conversation" },
				conversationId: conversation.id,
			});
			await tx.doc(Progress, id);
			tx.setTask({
				id,
				conversationId: conversation.id,
				kind: "work",
				version: 1,
				input: null,
				background: false,
				abortRequested: false,
				state: { status: "terminal", outcome: { status: "completed", result: null } },
			});
			return id;
		}, context);
		expect((await storage.task(id, context))?.state).toEqual({
			status: "terminal",
			outcome: { status: "completed", result: null },
		});
		expect(await session.snapshot(Progress, id, context)).toBeUndefined();
		await session.close(context);
	});
});
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
