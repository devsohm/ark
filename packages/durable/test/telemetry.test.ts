import { expect, test, vi } from "vitest";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import {
	InMemoryTelemetryContext,
	NOOP_TELEMETRY_CONTEXT,
	type TelemetryContext,
	type TelemetrySpan,
} from "@ark/telemetry";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "@ark/core/context";
import {
	createRegistry,
	defineExtension,
	defineTask,
	defineTool,
	DURABLE_TELEMETRY_SCHEMA,
	Runtime,
	LiveDoc,
	MemoryStorage,
	type Report,
} from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";

test("a failed task migration reports once and a corrected definition resumes saved work", async () => {
	const telemetry = new InMemoryTelemetryContext(),
		registry = createRegistry(),
		reports: Report[] = [],
		failure = new Error("The checkpoint conversion failed");
	let runs = 0;
	const task = defineTask<null, { phase: "run" }, number>({
		name: "reported-migration",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, current) {
				runs++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: 42 } }), current);
			},
		},
		async abort() {},
	});
	registry.install({ name: "migration", tasks: [task] });
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry, telemetry, onReport: (report) => reports.push(report) },
		context,
	);
	try {
		const conversation = await runtime.root(context);
		const id = await conversation.commit(
			(tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }),
			context,
		);
		registry.install({
			name: "migration",
			tasks: [
				defineTask<null, { phase: "run" }, number>({
					...task.definition,
					version: 2,
					migrate() {
						throw failure;
					},
				}),
			],
		});
		runtime.resume();
		await expect
			.poll(() => reports)
			.toEqual([
				{
					kind: "migration_failed",
					task: { id, kind: task.definition.name, conversationId: conversation.id },
					extension: "migration",
					error: failure,
				},
			]);
		expect((await runtime.inspect(context)).tasks[0]?.state).toMatchObject({
			kind: "blocked",
			reason: "migration_failed",
		});
		expect(runs).toBe(0);
		expect(await runtime.getTask(id, context)).toMatchObject({ version: 1, state: { status: "pending" } });
		registry.install({
			name: "migration",
			tasks: [
				defineTask<null, { phase: "run" }, number>({
					...task.definition,
					version: 2,
					migrate() {
						return { input: null, checkpoint: { phase: "run" } };
					},
				}),
			],
		});
		expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: 42 });
		expect(runs).toBe(1);
		expect(reports).toHaveLength(1);
		expect(telemetry.getMetrics().filter((metric) => metric.name === "ark.durable.reports")).toMatchObject([
			{ value: 1, attributes: { type: "migration_failed" } },
		]);
	} finally {
		await runtime.close(context);
	}
});

test("a steering submission links its trace to the running task", async () => {
	const telemetry = new InMemoryTelemetryContext();
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	const models = createModels(),
		provider = fauxProvider();
	models.setProvider(provider.provider);
	provider.setResponses([
		async () => {
			entered.resolve();
			await release.promise;
			return fauxAssistantMessage("First answer");
		},
		fauxAssistantMessage("Steering answer"),
	]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry: createRegistry(), telemetry, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		const first = await conversation.submit({ type: "input", content: "Start" }, context);
		await entered.promise;
		const live = await runtime.snapshot(LiveDoc, conversation.id, context);
		if (live?.run === undefined) throw new Error("The conversation has no running task");
		const task = await runtime.getTask(live.run.taskId, context);
		if (task?.trace === undefined) throw new Error("The running task has no trace");
		const steering = await conversation.submit({ type: "input", content: "Adjust", whenBusy: "steer" }, context);
		const span = telemetry.getSpans().find((item) => item.attributes["submission.id"] === steering.id);
		expect(span?.links).toContainEqual({ context: task.trace, attributes: {} });
		release.resolve();
		expect(await first.wait(context)).toMatchObject({ status: "done" });
		expect(await steering.wait(context)).toMatchObject({ status: "done" });
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("an entry telemetry failure cannot undo acknowledged writes or suppress commit observers", async () => {
	const failure = new Error("Entry event sink refused");
	const reports: Report[] = [];
	class Session extends SessionImpl {
		override report(error: unknown, info: Parameters<SessionImpl["report"]>[1] = { kind: "listener_error" }) {
			reports.push({ ...info, error });
		}
	}
	const storage = new MemoryStorage();
	const session = new Session(storage);
	const invocation = withTelemetry(
		{
			...NOOP_TELEMETRY_CONTEXT,
			addEvent() {
				throw failure;
			},
		},
		context,
	);
	const publications: unknown[] = [];
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		session.observeCommits({ advance: (publication) => publications.push(publication), end() {} });
		for (const kind of ["first", "second"]) {
			const entry = await session.commit((tx) => tx.appendEntry(conversation.id, { kind }), invocation);
			expect((await storage.entry(entry.id, context))?.entry).toEqual(entry);
		}
		expect(publications).toHaveLength(2);
		expect(reports).toEqual([
			{ kind: "host_error", callback: "telemetry", error: failure },
			{ kind: "host_error", callback: "telemetry", error: failure },
		]);
		await session.close(context);
		expect(await session.closed).toEqual({ kind: "closed" });
	} finally {
		await session.close(context);
	}
});

test("declares every scheduler report reason in submission and phase spans", () => {
	const reasons = ["threw", "restart_limit", "interrupted", "missing_task", "task_too_old", "migration_failed"];
	for (const name of ["ark.durable.submit", "ark.durable.phase"] as const) {
		expect(DURABLE_TELEMETRY_SCHEMA.spans[name].events["ark.durable.report"].attributes.reason.values).toEqual(reasons);
	}
});

test.each([false, true])("a span-only adapter observes phases with a stored trace: %s", async (storedTrace) => {
	const names: string[] = [];
	const telemetry: TelemetryContext = {
		startSpan(options, callback) {
			names.push(options.name);
			return NOOP_TELEMETRY_CONTEXT.startSpan(options, (span) => {
				const { metrics: _metrics, propagation: _propagation, ...methods } = span;
				const plain: TelemetrySpan = { ...methods, startSpan: telemetry.startSpan };
				return callback(plain);
			});
		},
	};
	const task = defineTask<null, { phase: "run" }, number>({
		name: "span-only",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: 42 } }), ctx);
			},
		},
		async abort(_record, runtime, ctx) {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const registry = createRegistry();
	registry.install({ name: "span-only", tasks: [task] });
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry, telemetry }, context);
	try {
		const root = await runtime.root(context);
		const id = await root.commit(
			(tx) =>
				tx.createTask(task, null, {
					ownership: { kind: "conversation" },
					...(storedTrace ? { trace: { external: "saved-carrier" } } : {}),
				}),
			context,
		);
		runtime.resume();
		expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: 42 });
		expect(names.filter((name) => name === "ark.durable.phase")).toEqual(["ark.durable.phase"]);
	} finally {
		await runtime.close(context);
	}
});

const TwoPhase = defineTask<null, { phase: "first" | "last" }, number>({
	name: "traced-progress",
	version: 1,
	initial: () => ({ phase: "first" }),
	phases: {
		async first(_record, runtime, ctx) {
			await runtime.commit(() => ({ status: "running", checkpoint: { phase: "last" } }), ctx);
		},
		async last(_record, runtime, ctx) {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: 42 } }), ctx);
		},
	},
	async abort(_record, runtime, ctx) {
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
	},
});

test("creation trace links survive every phase of the first invocation", async () => {
	const telemetry = new InMemoryTelemetryContext();
	const parent = await telemetry.startSpan({ name: "creator" }, (span) => telemetry.inject(span));
	const linked = await telemetry.startSpan({ name: "related" }, (span) => telemetry.inject(span));
	if (!parent || !linked) throw new Error("The recorder did not supply trace carriers");
	const registry = createRegistry();
	registry.install({ name: "traced-progress", tasks: [TwoPhase] });
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry, telemetry }, context);
	try {
		const root = await runtime.root(context);
		const id = await root.commit(
			(tx) =>
				tx.createTask(TwoPhase, null, {
					ownership: { kind: "conversation" },
					trace: parent,
					links: [linked],
				}),
			context,
		);
		runtime.resume();
		const task = await runtime.waitForTask(id, context);
		expect(task).toMatchObject({ trace: parent, links: [linked], state: { outcome: { result: 42 } } });
		await vi.waitFor(() => expect(telemetry.getSpans().every((span) => span.settled)).toBe(true));
		const phases = telemetry.getSpans().filter((span) => span.attributes["task.id"] === id);
		expect(phases.map((span) => span.attributes.phase)).toEqual(["first", "last"]);
		for (const phase of phases) {
			expect(phase.parentContext).toEqual(parent);
			expect(phase.links).toEqual([{ context: linked, attributes: {} }]);
		}
	} finally {
		await runtime.close(context);
	}
});

test("a failing active-task metric reports its failure without interrupting saved progress", async () => {
	const recorder = new InMemoryTelemetryContext();
	const failure = new Error("Metric sink unavailable");
	const reports: Report[] = [];
	const telemetry: TelemetryContext = {
		startSpan: recorder.startSpan.bind(recorder),
		metrics: {
			counter: recorder.counter.bind(recorder),
			histogram: recorder.histogram.bind(recorder),
			upDownCounter() {
				return {
					add: () => {
						throw failure;
					},
				};
			},
		},
	};
	const registry = createRegistry();
	registry.install({ name: "traced-progress", tasks: [TwoPhase] });
	const storage = new MemoryStorage();
	const runtime = await Runtime.open(
		storage,
		{ models: createModels(), registry, telemetry, onReport: (report) => reports.push(report) },
		context,
	);
	try {
		const root = await runtime.root(context);
		const id = await root.commit(
			(tx) => tx.createTask(TwoPhase, null, { ownership: { kind: "conversation" } }),
			context,
		);
		runtime.resume();
		expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: 42 });
		await runtime.waitForIdle(context);
		expect((await storage.task(id, context))?.state.outcome).toEqual({ status: "completed", result: 42 });
		expect(reports).toEqual([
			{ kind: "host_error", callback: "telemetry", error: failure },
			{ kind: "host_error", callback: "telemetry", error: failure },
		]);
	} finally {
		await runtime.close(context);
	}
});

test("admission telemetry waits for durability and keeps tool and conversation content out of its metadata", async () => {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let hold = false;
	class Storage extends MemoryStorage {
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			if (hold) {
				hold = false;
				entered.resolve();
				await release.promise;
			}
			return super.commit(...args);
		}
	}
	const telemetry = new InMemoryTelemetryContext();
	const registry = createRegistry();
	const models = createModels();
	const provider = fauxProvider();
	models.setProvider(provider.provider);
	let executions = 0;
	registry.install(
		defineExtension({
			name: "lookup",
			tools: [
				defineTool({
					name: "lookup",
					description: "Read a private value",
					parameters: Type.Object({ value: Type.String() }),
					async execute({ value }) {
						expect(value).toBe("private-argument");
						executions++;
						return { output: [{ type: "text", text: "private-result" }], details: { value: "private-details" } };
					},
				}),
			],
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("lookup", { value: "private-argument" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("private-answer"),
	]);
	const runtime = await Runtime.open(
		new Storage(),
		{ registry, models, telemetry, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const root = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		hold = true;
		const admitted = root.submit({ type: "input", content: "private-input" }, context);
		await entered.promise;
		const inFlight = telemetry.getSpans().find((span) => span.name === "ark.durable.submit");
		expect(inFlight).toMatchObject({ settled: false, events: [] });
		release.resolve();
		const submission = await admitted;
		const result = await submission.wait(context);
		expect(result).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		expect(executions).toBe(1);
		const spans = telemetry.getSpans();
		const admission = spans.find((span) => span.name === "ark.durable.submit");
		expect(admission).toMatchObject({
			settled: true,
			attributes: { "submission.id": submission.id, result: "placed" },
		});
		expect(admission?.events).toContainEqual({
			name: "ark.durable.entry",
			attributes: { "entry.id": expect.any(Number), "entry.kind": "ark.user" },
		});
		expect(spans).toContainEqual(
			expect.objectContaining({
				name: "ark.durable.phase",
				attributes: expect.objectContaining({ "tool.name": "lookup" }),
			}),
		);
		const metadata = JSON.stringify(spans.map(({ attributes, events }) => ({ attributes, events })));
		const transcript = JSON.stringify((await root.entries({}, 20, undefined, context)).items);
		for (const value of ["private-input", "private-argument", "private-result", "private-details", "private-answer"]) {
			expect(transcript).toContain(value);
			expect(metadata).not.toContain(value);
		}
	} finally {
		release.resolve();
		await runtime.close(context);
	}
	const active = telemetry.getMetrics().filter((metric) => metric.name === "ark.durable.tasks.active");
	expect(active.length).toBeGreaterThan(0);
	expect(active.reduce((total, metric) => total + metric.value, 0)).toBe(0);
});
