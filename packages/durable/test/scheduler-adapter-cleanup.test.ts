import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { InMemoryTelemetryContext, NOOP_TELEMETRY_CONTEXT, type TelemetryContext } from "@ark/telemetry";
import { afterEach, expect, test, vi } from "vitest";
import {
	createRegistry,
	defineTask,
	Runtime,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	type Report,
	type SetTimer,
	type TaskId,
} from "../src/index.ts";
import { nativeTimer } from "../src/tasks/timers.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { closeSchedulers, open } from "./scheduler-support.ts";
afterEach(closeSchedulers);

test("a platform timer delivered after task completion cannot run its old callback", async () => {
	let queued: (() => void) | undefined,
		cancellations = 0,
		fired = 0;
	const setTimer: SetTimer = (callback, delay, options) => {
		if (delay === 12345 && !options.background) {
			queued = callback;
			return () => {
				cancellations++;
			};
		}
		return nativeTimer(callback, delay, options);
	};
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "late-platform-callback",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				runtime.setTimer(() => {
					fired++;
				}, 12345);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "timed-work", tasks: [Work] });
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry, setTimer }, context);
	try {
		const root = await runtime.root(context),
			id = await root.commit((tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }), context);
		runtime.resume();
		await runtime.waitForTask(id, context);
		await runtime.waitForIdle(context);
		await vi.waitFor(() => expect(cancellations).toBe(1));
		expect(queued).toBeDefined();
		queued?.();
		expect(fired).toBe(0);
	} finally {
		await runtime.close(context);
	}
});

test("a task that declares itself orphaned records that reason on its phase span", async () => {
	const telemetry = new InMemoryTelemetryContext();
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "explicit-orphan",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				await runtime.commit(
					() => ({
						status: "terminal",
						outcome: { status: "orphaned", reason: "External work is no longer available" },
					}),
					ctx,
				);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "orphan-work", tasks: [Work] });
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry, telemetry }, context);
	try {
		const root = await runtime.root(context),
			id = await root.commit((tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }), context);
		runtime.resume();
		expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe("orphaned");
		await vi.waitFor(() =>
			expect(telemetry.getSpans().find((span) => span.attributes["task.id"] === id)?.settled).toBe(true),
		);
		expect(telemetry.getSpans().find((span) => span.attributes["task.id"] === id)?.status).toEqual({
			status: "error",
			error: { name: "task_orphaned", message: "External work is no longer available" },
		});
	} finally {
		await runtime.close(context);
	}
});

test("a throwing phase telemetry adapter reports the host error and releases the invocation for retry", async () => {
	const failure = new Error("Span sink refused"),
		reports: Report[] = [];
	let refused = false,
		executions = 0;
	const telemetry: TelemetryContext = {
		startSpan(options, callback) {
			if (options.name === "ark.durable.phase" && !refused) {
				refused = true;
				throw failure;
			}
			return NOOP_TELEMETRY_CONTEXT.startSpan(options, callback);
		},
	};
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "span-sink-retry",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				executions++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "span-work", tasks: [Work] });
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry, telemetry, onReport: (report) => reports.push(report) },
		context,
	);
	try {
		const root = await runtime.root(context),
			id = await root.commit((tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }), context);
		runtime.resume();
		expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe("completed");
		expect(executions).toBe(1);
		expect(reports).toContainEqual(
			expect.objectContaining({ kind: "task_error", error: failure, task: expect.objectContaining({ id }) }),
		);
	} finally {
		await runtime.close(context);
	}
});

test("a restart-limit report survives an extension removed by the completion observer", async () => {
	const storage = new MemoryStorage();
	let executions = 0;
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "removed-after-limit",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				executions++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	const id = await storage.mintId<TaskId<null>>();
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			{
				type: "task",
				value: {
					id,
					kind: Work.definition.name,
					version: 1,
					conversationId: ROOT_CONVERSATION_ID,
					background: false,
					abortRequested: false,
					restarts: 1,
					input: null,
					state: { status: "pending", checkpoint: { phase: "run" } },
				},
			},
		],
		context,
	);
	const app = await open([Work], { storage, settings: { restartLimit: 1 } });
	app.session.observeCommits({
		advance(publication) {
			if (
				publication.changes.some(
					(change) => change.type === "task" && change.value.id === id && change.value.state.status === "terminal",
				)
			)
				app.registry.replace([]);
		},
		end() {},
	});
	app.scheduler.resume();
	expect((await app.scheduler.waitForTask(id, context)).state.outcome.status).toBe("faulted");
	await vi.waitFor(() =>
		expect(app.reports).toContainEqual(
			expect.objectContaining({ info: expect.objectContaining({ kind: "task_faulted", reason: "restart_limit" }) }),
		),
	);
	expect(executions).toBe(0);
	const report = app.reports.find(({ info }) => info.kind === "task_faulted");
	expect(report?.info).not.toHaveProperty("extension");
});
