import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import {
	createRegistry,
	defineTask,
	Runtime,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	type TaskId,
	type TaskRecord,
} from "../src/index.ts";

test("a recovered fail-fast wait overrides inherited restart cancellation and tolerates missing historical work", async () => {
	const storage = new MemoryStorage(),
		registry = createRegistry(),
		aborts: { input: string; reason: "restart" | undefined }[] = [],
		executed: string[] = [],
		reports: unknown[] = [];
	const Work = defineTask<string, { phase: "run" }, null>({
		name: "overlapping-cancellation",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(task, runtime, ctx) {
				executed.push(task.input);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort(task, runtime, ctx) {
			aborts.push({ input: task.input, reason: task.abortReason });
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	registry.install({ name: "overlapping-cancellation", tasks: [Work] });
	const parent = await storage.mintId<TaskId<null>>(),
		child = await storage.mintId<TaskId<null>>(),
		observer = await storage.mintId<TaskId<null>>(),
		failed = await storage.mintId<TaskId<null>>(),
		missing = await storage.mintId<TaskId<null>>();
	const base = {
		kind: Work.definition.name,
		version: 1,
		conversationId: ROOT_CONVERSATION_ID,
		background: false,
		abortRequested: false,
	};
	const records: TaskRecord<string, { phase: "run" }, null>[] = [
		{
			...base,
			id: parent,
			input: "parent",
			abortRequested: true,
			abortReason: "restart",
			state: { status: "pending", checkpoint: { phase: "run" } },
		},
		{ ...base, id: child, input: "child", owner: parent, state: { status: "pending", checkpoint: { phase: "run" } } },
		{
			...base,
			id: observer,
			input: "observer",
			state: { status: "waiting", checkpoint: { phase: "run" }, on: [child, failed, missing], policy: "failFast" },
		},
		{
			...base,
			id: failed,
			input: "failed",
			state: { status: "terminal", outcome: { status: "failed", error: { message: "Earlier failure" } } },
		},
	];
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			...records.map((value) => ({ type: "task" as const, value })),
		],
		context,
	);
	const runtime = await Runtime.open(
		storage,
		{ registry, models: createModels(), onReport: (report) => reports.push(report) },
		context,
	);
	try {
		runtime.resume();
		for (const id of [parent, child])
			expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		expect((await runtime.waitForTask(observer, context)).state.outcome.status).toBe("completed");
		await runtime.waitForIdle(context);
		expect(aborts).toEqual(
			expect.arrayContaining([
				{ input: "parent", reason: "restart" },
				{ input: "child", reason: undefined },
			]),
		);
		expect(aborts).toHaveLength(2);
		expect(executed).toEqual(["observer"]);
		expect(await runtime.getTask(missing, context)).toBeUndefined();
		expect(reports).toEqual([]);
	} finally {
		await runtime.close(context);
	}
});
