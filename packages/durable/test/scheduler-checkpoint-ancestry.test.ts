import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { afterEach, expect, test } from "vitest";
import { defineTask, MemoryStorage, ROOT_CONVERSATION_ID, type TaskId } from "../src/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { idFromNumber } from "../src/identifiers.ts";
import { Transaction } from "../src/session/transaction.ts";
import { closeSchedulers, open } from "./scheduler-support.ts";

afterEach(closeSchedulers);

test.each(["task", "conversation"] as const)(
	"a terminal checkpoint stays committed when its %s ancestor is missing",
	async (ancestor) => {
		const Work = defineTask<null, { phase: "run" }, null>({
			name: "ancestry-recovery",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run() {
					throw new Error("Recovery work must remain paused");
				},
			},
			async abort() {
				throw new Error("Recovery work must remain paused");
			},
		});
		const storage = new MemoryStorage(),
			parent = idFromNumber<TaskId<null>>(2),
			missing = idFromNumber<TaskId>(100);
		await commitWrites(
			storage,
			[
				{
					type: "conversation",
					value: {
						id: ROOT_CONVERSATION_ID,
						...(ancestor === "conversation"
							? { owner: { taskId: missing, conversationId: ROOT_CONVERSATION_ID } }
							: {}),
					},
				},
				{
					type: "task",
					value: {
						id: parent,
						kind: Work.definition.name,
						version: 1,
						input: null,
						conversationId: ROOT_CONVERSATION_ID,
						...(ancestor === "task" ? { owner: missing } : {}),
						background: false,
						abortRequested: false,
						state: { status: "pending", checkpoint: { phase: "run" } },
					},
				},
			],
			context,
		);
		const { session, scheduler, registry } = await open([Work], { storage });
		const record = await storage.task(parent, context);
		if (!record) throw new Error("The stored task must exist");
		await session.commit((tx) => {
			if (!(tx instanceof Transaction)) throw new Error("Expected the session transaction");
			tx.setTask({
				...record,
				memos: undefined,
				state: { status: "terminal", outcome: { status: "completed", result: null } },
			});
		}, context);
		expect((await storage.task(parent, context))?.state).toEqual({
			status: "terminal",
			outcome: { status: "completed", result: null },
		});
		expect(await storage.task(missing, context)).toBeUndefined();

		expect((await scheduler.inspect(registry.snapshot())).scheduling).toBe("paused");
	},
);
