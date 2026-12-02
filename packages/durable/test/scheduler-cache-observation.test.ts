import { afterEach, expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { defineTask, UserEntry, type ConversationId } from "../src/index.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";
afterEach(closeSchedulers);

test("cache inspection exposes a non-finite adapter clock without losing saved conversation content", async () => {
	let now = 1000,
		inspect: () => Readonly<Record<string, number>> = () => ({});
	const observations: Readonly<Record<string, number>>[] = [];
	const Work = defineTask<ConversationId, { phase: "read" }, null>({
		name: "read-with-clock-fault",
		version: 1,
		initial: () => ({ phase: "read" }),
		phases: {
			async read(record, runtime, ctx) {
				now = Number.NaN;
				try {
					const result = await runtime.context(record.input, ctx);
					expect(result.messages).toContainEqual({ role: "user", content: "Saved independently", timestamp: 0 });
					observations.push(inspect());
				} finally {
					now = 1000;
				}
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	const app = await open([Work], { now: () => now, settings: { contextRetentionMs: 1000 } });
	inspect = () => app.scheduler.idleState;
	const owner = await root(app.session),
		other = await app.session.commit(async (tx) => {
			const other = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await tx.appendEntry(UserEntry, other.id, {
				model: [{ role: "user", content: "Saved independently", timestamp: 0 }],
			});
			return other.id;
		}, context);
	const task = await app.session.commit(
		(tx) => tx.createTask(Work, other, { conversationId: owner, ownership: { kind: "conversation" } }),
		context,
	);
	app.scheduler.resume();
	expect((await app.scheduler.waitForTask(task, context)).state.outcome.status).toBe("completed");
	await app.scheduler.waitForIdle(owner, context);
	expect(observations).toEqual([expect.objectContaining({ contexts: 1, idleContexts: 1, idleMismatches: 2 })]);
	expect(app.scheduler.idleState.idleMismatches).toBe(0);
	expect(app.reports).toEqual([]);
});

test("clock-adapter instrumentation can inspect the transient idle transition and its settled state", async () => {
	let inspect: (() => Readonly<Record<string, number>>) | undefined;
	const transitions: Readonly<Record<string, number>>[] = [];
	const Work = defineTask<null, { phase: "read" }, null>({
		name: "observe-idle-transition",
		version: 1,
		initial: () => ({ phase: "read" }),
		phases: {
			async read(record, runtime, ctx) {
				await runtime.context(record.conversationId, ctx);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	const app = await open([Work], {
		now: () => {
			const state = inspect?.();
			if (state?.idleMismatches) transitions.push(state);
			return 1000;
		},
		settings: { contextRetentionMs: 1000 },
	});
	inspect = () => app.scheduler.idleState;
	const conversation = await root(app.session);
	await app.session.commit(
		(tx) =>
			tx.appendEntry(UserEntry, conversation, {
				model: [{ role: "user", content: "Keep this context", timestamp: 0 }],
			}),
		context,
	);
	const task = await app.session.commit(
		(tx) => tx.createTask(Work, null, { conversationId: conversation, ownership: { kind: "conversation" } }),
		context,
	);
	app.scheduler.resume();
	expect((await app.scheduler.waitForTask(task, context)).state.outcome.status).toBe("completed");
	await app.scheduler.waitForIdle(conversation, context);
	expect(transitions).toContainEqual(expect.objectContaining({ contexts: 1, idleContexts: 0, idleMismatches: 1 }));
	expect(app.scheduler.idleState).toMatchObject({ contexts: 1, idleContexts: 1, idleMismatches: 0 });
	expect(app.reports).toEqual([]);
});
