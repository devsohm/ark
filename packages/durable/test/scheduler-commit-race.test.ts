import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { defineTask } from "../src/index.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";

test("ending a phase while a commit is entering cannot publish a rejected callback", async () => {
	let accepted = 0,
		rejected = 0;
	for (const before of [false, true])
		for (let delay = 0; delay <= 32; delay++) {
			const ready = Promise.withResolvers<() => Promise<void>>(),
				finish = Promise.withResolvers<void>();
			let effects = 0;
			const Work = defineTask<null, { phase: "run" }, null>({
				name: "phase-commit-race",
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
				const commit = await ready.promise;
				if (before) {
					finish.resolve();
					for (let turn = 0; turn < delay; turn++) await Promise.resolve();
				}
				const pending = commit().then(
					() => ({ kind: "accepted" as const }),
					(error) => ({ kind: "rejected" as const, error }),
				);
				if (!before) for (let turn = 0; turn < delay; turn++) await Promise.resolve();
				finish.resolve();
				const result = await pending,
					task = await scheduler.waitForTask(id, context);
				if (result.kind === "accepted") {
					accepted++;
					expect(effects).toBe(1);
					expect(task?.state.outcome).toMatchObject({ status: "completed", result: null });
					expect(reports).toEqual([]);
				} else {
					rejected++;
					expect(String(result.error)).toMatch(/ended/i);
					expect(effects).toBe(0);
					expect(task?.state.outcome).toMatchObject({ status: "faulted" });
					expect(reports.map(({ info }) => info.kind)).toEqual(["task_faulted"]);
				}
			} finally {
				finish.resolve();
				await closeSchedulers();
			}
		}
	expect(accepted).toBeGreaterThan(0);
	expect(rejected).toBeGreaterThan(0);
});

test("shutdown during invocation admission never runs a refused callback", async () => {
	let accepted = 0,
		rejected = 0;
	for (let delay = 0; delay <= 32; delay++) {
		const ready = Promise.withResolvers<() => Promise<void>>(),
			finish = Promise.withResolvers<void>();
		let effects = 0;
		const Work = defineTask<null, { phase: "run" }, null>({
			name: "close-commit-race",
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
			const pending = commit().then(
				() => ({ kind: "accepted" as const }),
				(error) => ({ kind: "rejected" as const, error }),
			);
			for (let turn = 0; turn < delay; turn++) await Promise.resolve();
			const closing = session.close(context);
			finish.resolve();
			const result = await pending;
			await closing;
			if (result.kind === "accepted") {
				accepted++;
				expect(effects).toBe(1);
			} else {
				rejected++;
				expect(effects).toBe(0);
				expect(String(result.error)).toMatch(/ended|closed/i);
			}
			expect(await session.closed).toEqual({ kind: "closed" });
			expect(reports).toEqual([]);
		} finally {
			finish.resolve();
			await closeSchedulers();
		}
	}
	expect(accepted).toBeGreaterThan(0);
	expect(rejected).toBeGreaterThan(0);
});
