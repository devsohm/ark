import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, afterEach } from "vitest";
import { defineTask, MemoryStorage, ROOT_CONVERSATION_ID, type TaskId } from "../src/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { blockedSubject } from "../src/tasks/scheduler.ts";
import { idFromNumber } from "../src/identifiers.ts";
import { open, closeSchedulers } from "./scheduler-support.ts";
afterEach(closeSchedulers);

test("an ordinary cancellation supersedes restart cancellation and repeated cancellation stays idempotent", async () => {
	const storage = new MemoryStorage(),
		id = idFromNumber<TaskId<null>>(2),
		events: string[] = [];
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "cancel-checkpoint",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run() {
				throw new Error("Should only abort");
			},
		},
		async abort(task, runtime, ctx) {
			events.push(task.abortReason ?? "ordinary");
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			{
				type: "task",
				value: {
					id,
					kind: Work.definition.name,
					version: 1,
					input: null,
					conversationId: ROOT_CONVERSATION_ID,
					background: false,
					abortRequested: true,
					abortReason: "restart",
					state: { status: "pending", checkpoint: { phase: "run" } },
				},
			},
		],
		context,
	);
	const { session, scheduler } = await open([Work], { storage });
	const before = await storage.task(id, context);
	if (!before) throw new Error("Expected the saved task");
	expect(blockedSubject(before)).toMatchObject({ abortReason: "restart", abortRequested: true });
	expect(await scheduler.abort(id, context, true)).toBe("marked");
	expect((await storage.task(id, context))?.abortReason).toBe("restart");
	expect(await scheduler.abort(id, context)).toBe("marked");
	expect((await storage.task(id, context))?.abortReason).toBeUndefined();
	expect(await scheduler.abort(id, context)).toBe("marked");
	const cancelled = scheduler.abortConversation(ROOT_CONVERSATION_ID, false, context);
	await session.readOnLine(async () => undefined);
	scheduler.resume();
	await cancelled;
	expect((await storage.task(id, context))?.state).toEqual({ status: "terminal", outcome: { status: "aborted" } });
	expect(events).toEqual(["ordinary"]);
});

test("a scheduler inspection after shutdown reports the closing lifecycle", async () => {
	const { session, scheduler, registry } = await open([]);
	await session.close(context);
	expect(await scheduler.inspect(registry.snapshot())).toEqual({ scheduling: "closing", tasks: [] });
});
