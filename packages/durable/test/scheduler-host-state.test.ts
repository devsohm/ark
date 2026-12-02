import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { afterEach, expect, test, vi } from "vitest";
import {
	defineTask,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	UserEntry,
	type NextTaskState,
	type TaskId,
} from "../src/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { idFromNumber } from "../src/identifiers.ts";
import { endedByCrashes } from "../src/tasks/scheduler.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";
afterEach(closeSchedulers);
test.each(["interrupted", "marked"] as const)(
	"a %s outcome reports zero restarts when there was no earlier restart",
	async (mode) => {
		const Work = defineTask<null, { phase: "run" }, null>({
			name: "explicit-interruption",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run(_record, runtime, ctx) {
					const next: NextTaskState<{ phase: "run" }, null> = {
						status: "terminal",
						outcome: {
							status: "failed",
							error: {
								message: "Host interrupted",
								...(mode === "interrupted" ? { detail: { reason: "interrupted" } } : {}),
							},
						},
					};
					await runtime.commit(() => (mode === "marked" ? endedByCrashes(next, "Marked interruption") : next), ctx);
				},
			},
			async abort() {},
		});
		const app = await open([Work]),
			conversationId = await root(app.session),
			id = await app.session.commit(
				(tx) => tx.createTask(Work, null, { conversationId, ownership: { kind: "conversation" } }),
				context,
			);
		app.scheduler.resume();
		expect((await app.scheduler.waitForTask(id, context)).state.outcome.status).toBe("failed");
		await vi.waitFor(() =>
			expect(app.reports).toContainEqual(
				expect.objectContaining({
					info: expect.objectContaining({
						kind: "task_interrupted",
						reason: mode === "marked" ? "restart_limit" : "interrupted",
						restarts: 0,
					}),
				}),
			),
		);
	},
);
test.each([0, 1000])(
	"context cache inspection distinguishes active and settled work at retention %i",
	async (retention) => {
		const entered = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		const Work = defineTask<null, { phase: "run" }, null>({
			name: "cached-context-lifetime",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run(record, runtime, ctx) {
					await runtime.context(record.conversationId, ctx);
					entered.resolve();
					await release.promise;
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
				},
			},
			async abort() {},
		});
		const app = await open([Work], { settings: { contextRetentionMs: retention } }),
			conversationId = await root(app.session);
		await app.session.commit(
			(tx) =>
				tx.appendEntry(UserEntry, conversationId, {
					model: [{ role: "user", content: "Saved context", timestamp: 0 }],
				}),
			context,
		);
		const id = await app.session.commit(
			(tx) => tx.createTask(Work, null, { conversationId, ownership: { kind: "conversation" } }),
			context,
		);
		try {
			app.scheduler.resume();
			await entered.promise;
			expect(app.scheduler.idleState).toMatchObject({ contexts: 1, idleContexts: 0, idleMismatches: 0 });
			release.resolve();
			await app.scheduler.waitForTask(id, context);
			await app.scheduler.waitForIdle(conversationId, context);
			expect(app.scheduler.idleState).toMatchObject({
				contexts: retention === 0 ? 0 : 1,
				idleContexts: retention === 0 ? 0 : 1,
				idleMismatches: 0,
			});
		} finally {
			release.resolve();
		}
	},
);
test("an unrelated cancellation does not cancel recovered work with a missing ancestor", async () => {
	let executions = 0,
		aborts = 0;
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "unknown-ancestor-and-cancel",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				executions++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort(_record, runtime, ctx) {
			aborts++;
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const storage = new MemoryStorage(),
		work = idFromNumber<TaskId<null>>(2),
		cancel = idFromNumber<TaskId<null>>(3),
		missing = idFromNumber<TaskId>(100);
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			...(
				[
					{ id: work, owner: missing, abortRequested: false },
					{ id: cancel, abortRequested: true },
				] as const
			).map((value) => ({
				type: "task" as const,
				value: {
					...value,
					kind: Work.definition.name,
					version: 1,
					input: null,
					conversationId: ROOT_CONVERSATION_ID,
					background: false,
					state: { status: "pending" as const, checkpoint: { phase: "run" } },
				},
			})),
		],
		context,
	);
	const app = await open([Work], { storage });
	app.scheduler.resume();
	expect((await app.scheduler.waitForTask(work, context)).state.outcome).toEqual({ status: "completed", result: null });
	expect((await app.scheduler.waitForTask(cancel, context)).state.outcome.status).toBe("aborted");
	expect([executions, aborts]).toEqual([1, 1]);
	expect(await storage.task(missing, context)).toBeUndefined();
});
