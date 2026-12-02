import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { afterEach, expect, test } from "vitest";
import { defineTask, MemoryStorage, ROOT_CONVERSATION_ID, type ConversationId, type TaskId } from "../src/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { closeSchedulers, open } from "./scheduler-support.ts";

afterEach(closeSchedulers);

test("a queued storage failure after an ownership scan preserves the saved owner and closes cleanly", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		reading = Promise.withResolvers<void>(),
		failRead = Promise.withResolvers<void>();
	const failure = new Error("The later storage read failed");
	class Storage extends MemoryStorage {
		paused: ConversationId | undefined;
		armed = false;
		savedTasks: Awaited<ReturnType<MemoryStorage["scanTasks"]>> | undefined;
		savedEntries: Awaited<ReturnType<MemoryStorage["scanEntries"]>> | undefined;
		override async close(call: Parameters<MemoryStorage["close"]>[0]) {
			this.savedTasks = await this.scanTasks({}, 10, undefined, call);
			this.savedEntries = await this.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, 10, undefined, call);
			await super.close(call);
		}
		override async conversation(...args: Parameters<MemoryStorage["conversation"]>) {
			if (args[0] === this.paused) {
				this.paused = undefined;
				entered.resolve();
				await release.promise;
			}
			return super.conversation(...args);
		}
		override async scanEntries(...args: Parameters<MemoryStorage["scanEntries"]>) {
			if (!this.armed) return super.scanEntries(...args);
			this.armed = false;
			reading.resolve();
			await failRead.promise;
			throw failure;
		}
	}
	const task = defineTask<null, { phase: "wait" }, null>({
		name: "ownership-storage-failure",
		version: 1,
		initial: () => ({ phase: "wait" }),
		phases: { wait: async () => {} },
		abort: async () => {},
	});
	const storage = new Storage(),
		owner = await storage.mintId<TaskId<null>>(),
		branch = await storage.mintId<ConversationId>();
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			{
				type: "task",
				value: {
					id: owner,
					kind: task.definition.name,
					version: 1,
					input: null,
					conversationId: ROOT_CONVERSATION_ID,
					background: false,
					abortRequested: false,
					state: { status: "terminal", outcome: { status: "completed", result: null } },
				},
			},
			{ type: "conversation", value: { id: branch, owner: { conversationId: ROOT_CONVERSATION_ID, taskId: owner } } },
		],
		context,
	);
	const { session, scheduler, reports } = await open([task], { storage });
	storage.paused = branch;
	const scanning = scheduler.abortConversation(branch, false, context);
	const scanned = scanning.then(
		() => ({ completed: true }),
		(error: unknown) => ({ error }),
	);
	try {
		await entered.promise;
		storage.armed = true;
		const refused = session.commit(async (tx) => {
			await tx.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, 10);
			await tx.appendEntry(ROOT_CONVERSATION_ID, { kind: "uncommitted-write" });
		}, context);
		const rejected = expect(refused).rejects.toBe(failure);
		release.resolve();
		await reading.promise;
		expect(await scanned).toEqual({ completed: true });
		failRead.resolve();
		await rejected;
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		expect(storage.savedTasks?.items).toHaveLength(1);
		expect(storage.savedTasks?.items[0]).toMatchObject({
			id: owner,
			conversationId: ROOT_CONVERSATION_ID,
			state: { status: "terminal", outcome: { status: "completed", result: null } },
		});
		expect(storage.savedEntries?.items).toEqual([]);
		expect(reports).toEqual([]);
	} finally {
		release.resolve();
		failRead.resolve();
		await Promise.allSettled([scanning]);
	}
});
