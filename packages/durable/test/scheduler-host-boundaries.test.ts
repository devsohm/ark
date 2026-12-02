import { createModels } from "@ark/ai";
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, it } from "vitest";
import {
	createRegistry,
	defineTask,
	Runtime,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	type RuntimeSettings,
	type CommitResult,
	type Report,
	type TaskId,
} from "../src/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

it.each(["restartLimit", "contextRetentionMs"] as const)(
	"a failed %s setting reports its host error and uses the scheduling fallback",
	async (field) => {
		const failure = new Error(`Cannot read ${field}`),
			reports: Report[] = [];
		let executions = 0;
		const task = defineTask<null, { phase: "run" }, null>({
			name: "host-setting-recovery",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run(_record, runtime, call) {
					executions++;
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), call);
				},
			},
			abort: async () => {},
		});
		const storage = new MemoryStorage(),
			id = await storage.mintId<TaskId<null>>(),
			registry = createRegistry();
		registry.install({ name: "host-setting-recovery", tasks: [task] });
		await commitWrites(
			storage,
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				{
					type: "task",
					value: {
						id,
						kind: task.definition.name,
						version: 1,
						input: null,
						conversationId: ROOT_CONVERSATION_ID,
						background: false,
						abortRequested: false,
						restarts: 1,
						state: { status: "running", checkpoint: { phase: "run" } },
					},
				},
			],
			context,
		);
		const settings: RuntimeSettings = {
			get restartLimit() {
				if (field === "restartLimit") throw failure;
				return 5;
			},
			get contextRetentionMs() {
				if (field === "contextRetentionMs") throw failure;
				return 1000;
			},
		};
		const runtime = await Runtime.open(
			storage,
			{
				models: createModels(),
				registry,
				settings,
				onReport: (report) => {
					reports.push(report);
				},
			},
			context,
		);
		try {
			expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: null });
			expect(executions).toBe(1);
			expect(reports).toContainEqual(
				expect.objectContaining({ error: failure, kind: "host_error", callback: "settings" }),
			);
		} finally {
			await runtime.close(context);
		}
	},
);

it("inspection distinguishes a running child from its completing owner", async () => {
	const entered = Promise.withResolvers<void>(),
		ownerCommitted = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let childId: TaskId<null> | undefined;
	const child = defineTask<null, { phase: "run" }, null>({
		name: "inspection-child",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, call) {
				entered.resolve();
				await awaitWithContext(release.promise, call);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), call);
			},
		},
		abort: async () => {},
	});
	const owner = defineTask<null, { phase: "run" }, number>({
		name: "inspection-owner",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(record, runtime, call) {
				await runtime.commit(async (tx) => {
					childId = await tx.createTask(child, null, { ownership: { kind: "task", taskId: record.id } });
				}, call);
				await entered.promise;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: 42 } }), call);
				ownerCommitted.resolve();
			},
		},
		abort: async () => {},
	});
	const registry = createRegistry();
	registry.install({ name: "inspection", tasks: [owner, child] });
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const conversation = await runtime.root(context);
		const id = await conversation.commit(
			(tx) => tx.createTask(owner, null, { ownership: { kind: "conversation" } }),
			context,
		);
		runtime.resume();
		await ownerCommitted.promise;
		await expect
			.poll(async () => (await runtime.inspect(context)).tasks.find(({ record }) => record.id === id)?.state)
			.toEqual({ kind: "completing" });
		const inspection = await runtime.inspect(context);
		expect(inspection.scheduling).toBe("running");
		expect(inspection.tasks).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ record: expect.objectContaining({ id }), state: { kind: "completing" } }),
				expect.objectContaining({ record: expect.objectContaining({ id: childId }), state: { kind: "running" } }),
			]),
		);
		release.resolve();
		expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: 42 });
		expect((await runtime.inspect(context)).tasks).toEqual([]);
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

it("a failed reservation starts no handlers and leaves no invocation blocking shutdown", async () => {
	const failure = new Error("Reservation storage failed");
	class Storage extends MemoryStorage {
		refuse = false;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): Promise<CommitResult> {
			const [batches] = args;
			if (
				this.refuse &&
				batches.some((writes) =>
					writes.some((write) => write.type === "task" && write.value.state.status === "running"),
				)
			)
				return { kind: "refused", stored: 0, refused: failure };
			return super.commit(...args);
		}
	}
	let executions = 0;
	const task = defineTask<null, { phase: "run" }, null>({
		name: "refused-reservation",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async () => {
				executions++;
			},
		},
		abort: async () => {
			executions++;
		},
	});
	const storage = new Storage(),
		registry = createRegistry();
	registry.install({ name: "refused-reservation", tasks: [task] });
	const runtime = await Runtime.open(storage, { models: createModels(), registry }, context);
	try {
		const conversation = await runtime.root(context);
		await conversation.commit(async (tx) => {
			await tx.createTask(task, null, { ownership: { kind: "conversation" } });
			await tx.createTask(task, null, { ownership: { kind: "conversation" } });
		}, context);
		storage.refuse = true;
		runtime.resume();
		expect(await runtime.closed).toEqual({ kind: "failed", error: failure });
		expect(executions).toBe(0);
		await expect(runtime.close(context)).resolves.toBeUndefined();
	} finally {
		await runtime.close(context);
	}
});
