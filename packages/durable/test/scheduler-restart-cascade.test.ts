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

test.each([false, true].flatMap((restart) => [false, true].map((markedChild) => ({ restart, markedChild }))))(
	"recovered cancellation cascades through foreground work, restart=$restart, markedChild=$markedChild",
	async ({ restart, markedChild }) => {
		const storage = new MemoryStorage(),
			registry = createRegistry(),
			reports: unknown[] = [],
			ended: { input: string; reason: "restart" | undefined }[] = [],
			ran: string[] = [];
		const Job = defineTask<string, { phase: "run" }, null>({
			name: "restart-cascade",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run(task, runtime, ctx) {
					ran.push(task.input);
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
				},
			},
			async abort(task, runtime, ctx) {
				ended.push({ input: task.input, reason: task.abortReason });
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		registry.install({ name: "jobs", tasks: [Job] });
		const parent = await storage.mintId<TaskId<null>>(),
			child = await storage.mintId<TaskId<null>>(),
			grandchild = await storage.mintId<TaskId<null>>(),
			background = await storage.mintId<TaskId<null>>();
		const records: TaskRecord<string, { phase: "run" }, null>[] = [
			{ id: parent, input: "parent", abortRequested: true, ...(restart ? { abortReason: "restart" as const } : {}) },
			{
				id: child,
				input: "child",
				owner: parent,
				abortRequested: markedChild,
				...(markedChild ? { abortReason: "restart" as const } : {}),
			},
			{ id: grandchild, input: "grandchild", owner: child, abortRequested: false },
			{ id: background, input: "background", owner: parent, abortRequested: false },
		].map((task) => ({
			...task,
			kind: Job.definition.name,
			version: Job.definition.version,
			conversationId: ROOT_CONVERSATION_ID,
			background: task.id === background,
			state: { status: "pending", checkpoint: { phase: "run" } },
		}));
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
			{ models: createModels(), registry, onReport: (report) => reports.push(report) },
			context,
		);
		try {
			runtime.resume();
			for (const id of [parent, child, grandchild])
				expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe("aborted");
			expect((await runtime.waitForTask(background, context)).state.outcome.status).toBe("completed");
			await runtime.waitForIdle(context);
			expect(ended).toEqual(
				expect.arrayContaining([
					{ input: "parent", reason: restart ? "restart" : undefined },
					{ input: "child", reason: restart ? "restart" : undefined },
					// The child's existing cancellation reaches its descendants in the same reconciliation.
					{ input: "grandchild", reason: restart || markedChild ? "restart" : undefined },
				]),
			);
			expect(ended).toHaveLength(3);
			expect(ran).toEqual(["background"]);
			expect(reports).toEqual([]);
		} finally {
			await runtime.close(context);
		}
	},
);
