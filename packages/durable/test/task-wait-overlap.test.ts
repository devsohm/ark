import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	createRegistry,
	defineExtension,
	defineTask,
	Runtime,
	InboxDoc,
	MemoryStorage,
	type TaskId,
} from "../src/index.ts";

test.each(["allSettled", "any"] as const)(
	"a %s wait can name a child and its owner without joining background work",
	async (policy) => {
		const gates = {
			parent: Promise.withResolvers<void>(),
			child: Promise.withResolvers<void>(),
			background: Promise.withResolvers<void>(),
		};
		const completed = { status: "terminal", outcome: { status: "completed", result: null } } as const;
		const work = defineTask<keyof typeof gates, { phase: "run" }, null>({
			name: "overlap-work",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run(task, runtime, ctx) {
					await awaitWithContext(gates[task.input].promise, ctx);
					await runtime.commit(() => completed, ctx);
				},
			},
			async abort(_task, runtime, ctx) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const waiting = defineTask<TaskId[], { phase: "wait" | "finish" }, null>({
			name: "overlap-waiter",
			version: 1,
			initial: () => ({ phase: "wait" }),
			phases: {
				wait: (task, runtime, ctx) =>
					runtime.commit(() => ({ status: "waiting", checkpoint: { phase: "finish" }, on: task.input, policy }), ctx),
				finish: (_task, runtime, ctx) => runtime.commit(() => completed, ctx),
			},
			async abort(_task, runtime, ctx) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const registry = createRegistry();
		registry.install(defineExtension({ name: "overlapping-waits", tasks: [work, waiting] }));
		const reports: unknown[] = [];
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ registry, models: createModels(), onReport: ({ error }) => reports.push(error) },
			context,
		);
		try {
			const root = await runtime.root(context);
			const ids = await root.commit(async (tx) => {
				const parent = await tx.createTask(work, "parent", { ownership: { kind: "conversation" } });
				const child = await tx.createTask(work, "child", { ownership: { kind: "task", taskId: parent } });
				const nested = await tx.createConversation({ ownership: { kind: "task", taskId: parent } });
				const background = await tx.createTask(work, "background", {
					ownership: { kind: "conversation" },
					conversationId: nested.id,
					background: true,
				});
				const waiter = await tx.createTask(waiting, [child, parent], { ownership: { kind: "conversation" } });
				return { parent, child, background, waiter };
			}, context);
			runtime.resume();
			await vi.waitFor(async () => {
				expect((await runtime.getTask(ids.waiter, context))?.state).toMatchObject({
					status: "waiting",
					on: [ids.child, ids.parent],
					policy,
				});
				for (const id of [ids.parent, ids.child, ids.background])
					expect((await runtime.getTask(id, context))?.state.status).toBe("running");
			});
			gates.child.resolve();
			expect((await runtime.waitForTask(ids.child, context)).state).toEqual(completed);
			if (policy === "any") expect((await runtime.waitForTask(ids.waiter, context)).state).toEqual(completed);
			else expect((await runtime.getTask(ids.waiter, context))?.state.status).toBe("waiting");
			expect((await runtime.getTask(ids.parent, context))?.state.status).toBe("running");

			gates.parent.resolve();
			expect((await runtime.waitForTask(ids.parent, context)).state).toEqual(completed);
			expect((await runtime.waitForTask(ids.waiter, context)).state).toEqual(completed);
			expect((await runtime.getTask(ids.background, context))?.state.status).toBe("running");
			gates.background.resolve();
			expect((await runtime.waitForTask(ids.background, context)).state).toEqual(completed);
			await runtime.waitForIdle(context);
			expect(reports).toEqual([]);
		} finally {
			for (const gate of Object.values(gates)) gate.resolve();
			await runtime.close(context);
		}
	},
);

test("input queued under an owner already running its abort handler is withdrawn before that handler finishes", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	const owner = defineTask<null, { phase: "run" }, null>({
		name: "late-abort-input-owner",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async (_task, _runtime, ctx) => awaitWithContext(new Promise<void>(() => {}), ctx),
		},
		async abort(_task, runtime, ctx) {
			entered.resolve();
			await awaitWithContext(release.promise, ctx);
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "late-abort-inputs", tasks: [owner] }));
	const reports: unknown[] = [];
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ registry, models: createModels(), onReport: ({ error }) => reports.push(error) },
		context,
	);
	try {
		const root = await runtime.root(context);
		const { task, conversation } = await root.commit(async (tx) => {
			const task = await tx.createTask(owner, null, { ownership: { kind: "conversation" } });
			const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: task } });
			return { task, conversation: conversation.id };
		}, context);
		runtime.resume();
		await vi.waitFor(async () => expect((await runtime.getTask(task, context))?.state.status).toBe("running"));
		const aborting = runtime.abortTask(task, context);
		await entered.promise;
		const submission = await runtime.commit(async (tx) => {
			const input = await tx.createSubmission({ type: "input", conversationId: conversation, status: "queued" });
			(await tx.doc(InboxDoc, conversation)).items.push({ id: input.id, mode: "followUp", content: "arrived late" });
			return input;
		}, context);
		await vi.waitFor(async () =>
			expect(await (await runtime.submission(submission.id, context))?.status(context)).toMatchObject({
				status: "unanswered",
				reason: "aborted",
			}),
		);
		expect((await runtime.getTask(task, context))?.state.status).toBe("running");
		expect(await runtime.snapshot(InboxDoc, conversation, context)).toEqual({ items: [] });
		release.resolve();
		expect(await aborting).toBe("marked");
		expect((await runtime.waitForTask(task, context)).state).toEqual({
			status: "terminal",
			outcome: { status: "aborted" },
		});
		expect(reports).toEqual([]);
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});
