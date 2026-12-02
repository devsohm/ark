import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { createRegistry, defineExtension, defineTask, Runtime, MemoryStorage } from "../src/index.ts";
import { SCHEDULER_IDLE_STATE } from "../src/runtime.ts";
import { closeSchedulers, open as openScheduler, root as schedulerRoot } from "./scheduler-support.ts";
import type { Conversation, ConversationId } from "../src/index.ts";

async function fixture(backgroundTimers = false) {
	const clock = { now: 2_000, retention: 1_000 };
	const Read = defineTask<ConversationId, { phase: "read" }, null>({
		name: "context-reader",
		version: 1,
		initial: () => ({ phase: "read" }),
		phases: {
			read: async (task, runtime, ctx) => {
				await runtime.context(task.input, ctx);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		abort: async (_task, runtime, ctx) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "reader", tasks: [Read] }));
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models: createModels(),
			registry,
			now: () => clock.now,
			settings: () => ({ contextRetentionMs: clock.retention }),
			setTimer: (callback, delay, { background }) => {
				if (background && !backgroundTimers) return undefined;
				const timer = setTimeout(callback, delay);
				return () => clearTimeout(timer);
			},
		},
		context,
	);
	runtime.resume();
	const root = await runtime.root(context);
	const conversation = async () => {
		const created = await runtime.createConversation({ ownership: { kind: "ownerless" } }, context);
		await created.commit((tx) => tx.appendEntry(created.id, { kind: "note" }), context);
		return created;
	};
	const read = async (target: Conversation) => {
		const id = await root.commit(
			(tx) => tx.createTask(Read, target.id, { ownership: { kind: "conversation" } }),
			context,
		);
		await runtime.waitForTask(id, context);
	};
	const state = (): unknown => Reflect.get(runtime, SCHEDULER_IDLE_STATE);
	return { runtime, clock, conversation, read, state };
}

test("expires retained contexts in clock order without full-scope checks for unrelated tasks", async () => {
	const { runtime, clock, conversation, read, state } = await fixture();
	try {
		const late = await conversation();
		const early = await conversation();
		await read(late);
		clock.now = 1_000;
		await read(early);
		expect(state()).toEqual({ contexts: 2, idleContexts: 2, idleMismatches: 0, fullIdleChecks: 0 });
		clock.now = 2_500;
		await read(late);
		expect(state()).toEqual({ contexts: 1, idleContexts: 1, idleMismatches: 0, fullIdleChecks: 0 });
	} finally {
		await runtime.close(context);
	}
});

test("zero retention removes earlier contexts even after the clock moves backward", async () => {
	const { runtime, clock, conversation, read, state } = await fixture();
	try {
		const first = await conversation();
		const second = await conversation();
		await read(first);
		expect(state()).toMatchObject({ contexts: 1, idleContexts: 1 });
		clock.now = 1_000;
		clock.retention = 0;
		await read(second);
		expect(state()).toEqual({ contexts: 0, idleContexts: 0, idleMismatches: 0, fullIdleChecks: 0 });
	} finally {
		await runtime.close(context);
	}
});

test("completing a sleeping task preserves the original context retention deadline", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	let now = 1000;
	const sleeping = Promise.withResolvers<void>();
	const Work = defineTask<null, { phase: "read" }, null>({
		name: "retained-sleeper",
		version: 1,
		initial: () => ({ phase: "read" }),
		phases: {
			async read(task, runtime, ctx) {
				await runtime.context(task.conversationId, ctx);
				await runtime.sleepUntil(60000, task.state.checkpoint, ctx);
				sleeping.resolve();
			},
		},
		async abort() {},
	});
	const { session, scheduler } = await openScheduler([Work], {
		now: () => now,
		settings: { contextRetentionMs: 1000 },
	});
	try {
		const conversationId = await schedulerRoot(session);
		const id = await session.commit(async (tx) => {
			await tx.appendEntry(conversationId, { kind: "note" });
			return tx.createTask(Work, null, { ownership: { kind: "conversation" }, conversationId });
		}, context);
		scheduler.resume();
		await sleeping.promise;
		expect(scheduler.idleState).toMatchObject({ contexts: 1, idleContexts: 1 });
		now = 1500;
		await session.commitWith(async (tx) => {
			const task = await tx.task(id);
			if (!task || task.state.status !== "sleeping") throw new Error("The reader did not sleep");
			tx.setTask({
				...task,
				memos: undefined,
				state: { status: "terminal", outcome: { status: "completed", result: null } },
			});
		}, context);
		expect((await scheduler.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: null });
		expect(scheduler.idleState).toMatchObject({ contexts: 1, idleContexts: 1 });
		now = 2000;
		await vi.advanceTimersByTimeAsync(1000);
		expect(scheduler.idleState).toMatchObject({ contexts: 0, idleContexts: 0 });
	} finally {
		await closeSchedulers();
		vi.useRealTimers();
	}
});

test("the background deadline expires idle context without another task or commit", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const { runtime, clock, conversation, read, state } = await fixture(true);
	try {
		clock.retention = 20;
		const target = await conversation();
		await read(target);
		expect(state()).toMatchObject({ contexts: 1, idleContexts: 1, idleMismatches: 0 });
		clock.now += 20;
		await vi.advanceTimersByTimeAsync(20);
		expect(state()).toMatchObject({ contexts: 0, idleContexts: 0, idleMismatches: 0 });
		await read(target);
		expect(state()).toMatchObject({ contexts: 1, idleContexts: 1, idleMismatches: 0 });
	} finally {
		await runtime.close(context);
		vi.useRealTimers();
	}
});
