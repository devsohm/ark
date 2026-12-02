import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { defineTask, MemoryStorage } from "../src/index.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";

test("a phase that ends ahead of a queued invocation commit cannot run that commit's callback", async () => {
	const ready = Promise.withResolvers<() => Promise<void>>(),
		finish = Promise.withResolvers<void>(),
		blocked = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let effects = 0;
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "queued-phase-end",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime) {
				ready.resolve(() =>
					runtime.commit(() => {
						effects++;
						return { status: "terminal", outcome: { status: "completed", result: null } };
					}, context),
				);
				await finish.promise;
			},
		},
		async abort() {},
	});
	const { session, scheduler, reports } = await open([Work]);
	try {
		const conversationId = await root(session),
			id = await session.commit(
				(tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" }, conversationId }),
				context,
			);
		scheduler.resume();
		const commit = await ready.promise,
			barrier = session.commit(async () => {
				blocked.resolve();
				await release.promise;
			}, context);
		await blocked.promise;
		finish.resolve();
		await new Promise<void>((resolve) => setImmediate(resolve));
		const pending = commit();
		void pending.catch(() => {});
		release.resolve();
		await barrier;
		await expect(pending).rejects.toThrow(/ended/i);
		expect(effects).toBe(0);
		expect((await scheduler.waitForTask(id, context))?.state.outcome).toMatchObject({ status: "faulted" });
		expect(reports.map(({ info }) => info.kind)).toEqual(["task_faulted"]);
	} finally {
		release.resolve();
		finish.resolve();
		await closeSchedulers();
	}
});

test("shutdown refuses an invocation commit queued before closing without running its callback", async () => {
	const ready = Promise.withResolvers<() => Promise<void>>(),
		finish = Promise.withResolvers<void>(),
		blocked = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let effects = 0;
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "queued-close",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime) {
				ready.resolve(() =>
					runtime.commit(() => {
						effects++;
						return { status: "terminal", outcome: { status: "completed", result: null } };
					}, context),
				);
				await finish.promise;
			},
		},
		async abort() {},
	});
	const { session, scheduler, reports } = await open([Work]);
	try {
		const conversationId = await root(session);
		await session.commit(
			(tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" }, conversationId }),
			context,
		);
		scheduler.resume();
		const commit = await ready.promise;
		const barrier = session.commit(async () => {
			blocked.resolve();
			await release.promise;
		}, context);
		await blocked.promise;
		const pending = commit();
		void pending.catch(() => {});
		const closing = session.close(context);
		release.resolve();
		await barrier;
		await expect(pending).rejects.toThrow(/closed/i);
		expect(effects).toBe(0);
		finish.resolve();
		await closing;
		expect(await session.closed).toEqual({ kind: "closed" });
		expect(reports).toEqual([]);
	} finally {
		release.resolve();
		finish.resolve();
		await closeSchedulers();
	}
});

test("an invocation ending while an earlier task write is persisting cannot publish another edit", async () => {
	class Storage extends MemoryStorage {
		block = false;
		readonly entered = Promise.withResolvers<void>();
		readonly release = Promise.withResolvers<void>();
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			if (this.block) {
				this.block = false;
				this.entered.resolve();
				await this.release.promise;
			}
			return super.commit(...args);
		}
	}
	const ready = Promise.withResolvers<{ first(): Promise<void>; second(): Promise<void> }>(),
		finish = Promise.withResolvers<void>();
	let effects = 0;
	const Work = defineTask<null, { phase: "run"; tick: number }, null>({
		name: "persisting-invocation-end",
		version: 1,
		initial: () => ({ phase: "run", tick: 0 }),
		phases: {
			async run(_task, runtime) {
				ready.resolve({
					first: () => runtime.commit(() => ({ status: "running", checkpoint: { phase: "run", tick: 1 } }), context),
					second: () =>
						runtime.commit(() => {
							effects++;
							return { status: "terminal", outcome: { status: "completed", result: null } };
						}, context),
				});
				await finish.promise;
			},
		},
		async abort() {},
	});
	const storage = new Storage(),
		{ session, scheduler, reports } = await open([Work], { storage });
	try {
		const conversationId = await root(session);
		await session.commit(
			(tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" }, conversationId }),
			context,
		);
		scheduler.resume();
		const edit = await ready.promise;
		storage.block = true;
		const first = edit.first();
		await storage.entered.promise;
		const second = edit.second();
		void second.catch(() => {});
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(effects).toBe(0);
		const closing = session.close(context);
		finish.resolve();
		await new Promise<void>((resolve) => setImmediate(resolve));
		storage.release.resolve();
		await first;
		await expect(second).rejects.toThrow(/ended/i);
		await closing;
		expect(effects).toBe(0);
		expect(reports).toEqual([]);
		expect(await session.closed).toEqual({ kind: "closed" });
	} finally {
		storage.release.resolve();
		finish.resolve();
		await closeSchedulers();
	}
});
