import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	createRegistry,
	defineExtension,
	defineTask,
	Runtime,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	type TaskId,
	type WakeReason,
} from "../src/index.ts";

test("an any-wait wake includes endings that were pending while it was reserved", async () => {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const selected = Promise.withResolvers<void>();
	let held = false;
	let waiterInstalled = false;
	class DelayedStorage extends MemoryStorage {
		target: TaskId | undefined;
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			if (
				this.target !== undefined &&
				args[0].some((batch) =>
					batch.some(
						(write) =>
							write.type === "task" && write.value.id === this.target && write.value.state.status === "terminal",
					),
				)
			) {
				this.target = undefined;
				held = true;
				entered.resolve();
				await release.promise;
				held = false;
			}
			return super.commit(...args);
		}
	}
	const work = defineTask<null, { phase: "run" }, null>({
		name: "wake-ending",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: (_, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
		},
		async abort() {},
	});
	const seen: (WakeReason | undefined)[] = [];
	const waiter = defineTask<null, { phase: "finish" }, null>({
		name: "wake-waiter",
		version: 1,
		initial: () => ({ phase: "finish" }),
		phases: {
			finish: (record, runtime, ctx) => {
				seen.push(record.state.wake);
				return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	const storage = new DelayedStorage();
	const ended = await storage.mintId<TaskId<null>>();
	const ending = await storage.mintId<TaskId<null>>();
	const waiting = await storage.mintId<TaskId<null>>();
	const record = (id: TaskId<null>, kind: string) => ({
		id,
		kind,
		version: 1,
		conversationId: ROOT_CONVERSATION_ID,
		input: null,
		background: false,
		abortRequested: false,
	});
	await storage.commit(
		[
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				{
					type: "task",
					value: {
						...record(ended, work.definition.name),
						state: { status: "terminal", outcome: { status: "completed", result: null } },
					},
				},
				{
					type: "task",
					value: {
						...record(ending, work.definition.name),
						state: { status: "pending", checkpoint: { phase: "run" } },
					},
				},
				{
					type: "task",
					value: {
						...record(waiting, waiter.definition.name),
						state: {
							status: "waiting",
							checkpoint: { phase: "finish" },
							on: [ended, ending],
							policy: "any",
						},
					},
				},
			],
		],
		() => {},
		context,
	);
	const registry = createRegistry();
	registry.install(defineExtension({ name: "work", tasks: [work] }));
	const reader = {
		subscribe: registry.subscribe.bind(registry),
		snapshot: () => {
			if (held && waiterInstalled) {
				selected.resolve();
			}
			return registry.snapshot();
		},
	};
	const reports: unknown[] = [];
	const runtime = await Runtime.open(
		storage,
		{ models: createModels(), registry: reader, onWake() {}, onReport: (report) => reports.push(report) },
		context,
	);
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		storage.target = ending;
		runtime.resume();
		await entered.promise;
		waiterInstalled = true;
		registry.install(defineExtension({ name: "waiter", tasks: [waiter] }));
		await Promise.race([
			selected.promise,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, 100);
			}),
		]);
		release.resolve();
		await runtime.waitForIdle(context);
		expect(seen).toEqual([{ reason: "tasks", ended: [ended, ending] }]);
		expect(reports).toEqual([]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		release.resolve();
		await runtime.close(context);
	}
});
