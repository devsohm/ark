import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { SCHEDULER_IDLE_STATE } from "../src/runtime.ts";
import {
	createRegistry,
	defineExtension,
	defineSignal,
	defineTask,
	defineTool,
	Runtime,
	hook,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
	wrapTool,
	type Extension,
	type HookRegistration,
	type Report,
	type TaskId,
	type ToolPark,
	type ToolRegistration,
	type WakeReason,
} from "../src/index.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

const Result = defineSignal({ name: "jobs.result", version: 1, schema: Type.String() });

async function start(
	tools: readonly ToolRegistration[],
	hooks: readonly HookRegistration[] = [],
	now = () => Date.now(),
	extensions: readonly Extension[] = [],
) {
	const registry = createRegistry(),
		models = createModels(),
		provider = fauxProvider();
	const reports: Report[] = [];
	models.setProvider(provider.provider);
	registry.install(defineExtension({ name: "jobs", tools, hooks }));
	for (const extension of extensions) registry.install(extension);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall(tools[0]!.name, {}, { id: "job" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Finished"),
	]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry,
			now,
			onWake: () => {},
			onReport: (report) => reports.push(report),
			settings: { contextRetentionMs: 0, compaction: { enabled: false } },
		},
		context,
	);
	const conversation = await runtime.root(context, {
		agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
	});
	const input = await conversation.submit({ type: "input", content: "Run the job" }, context);
	return { runtime, conversation, input, registry, reports };
}
async function sleeping(f: Awaited<ReturnType<typeof start>>, phase: "call" | "parked" = "parked") {
	const find = async () =>
		(await f.runtime.inspect(context)).tasks.find(
			(task) =>
				task.record.kind === "ark.tool" &&
				task.record.state.status === "sleeping" &&
				(task.record.state.checkpoint as { phase: string }).phase === phase,
		)?.record;
	await vi.waitFor(async () => expect(await find()).toBeDefined(), { timeout: 800 });
	return (await find())!;
}

test("a tool releases its invocation while parked and keeps details until its final result", async () => {
	const runs: { wake: WakeReason | undefined; checkpoint: unknown }[] = [];
	const work = defineTool({
		name: "work",
		description: "Wait for external work",
		parameters: Type.Object({}),
		async execute(_args, api, ctx) {
			runs.push({ wake: api.wake, checkpoint: api.checkpoint });
			const result = await api.readSignal(Result, "finished", ctx);
			if (result?.kind === "value") return { output: [{ type: "text", text: result.value }] };
			api.output("Transient log");
			api.diagnostic({ severity: "info", message: "Job submitted" });
			void api.details({ job: "r42" }, ctx).catch(() => {});
			return { kind: "sleep", signals: [Result.key("finished")], checkpoint: { job: "r42" } };
		},
	});
	const f = await start([work]);
	try {
		const task = await sleeping(f);
		await vi.waitFor(() => expect(f.runtime.wake().active).toBe(false));
		expect(Reflect.get(f.runtime, SCHEDULER_IDLE_STATE)).toMatchObject({
			contexts: 0,
			idleContexts: 0,
			idleMismatches: 0,
		});
		const slot = (await f.runtime.snapshot(LiveDoc, f.conversation.id, context))?.tools?.[0];
		expect(slot).toMatchObject({
			status: "sleeping",
			details: { job: "r42" },
			diagnostics: [{ message: "Job submitted" }],
		});
		expect(slot?.output).toBeUndefined();
		expect(await f.runtime.signal(task.id, Result, "finished", "External result", context)).toBe("delivered");
		expect(await f.input.wait(context)).toMatchObject({ status: "done" });
		expect(runs).toEqual([
			{ wake: undefined, checkpoint: undefined },
			{ wake: { reason: "signal", signal: Result.name, key: "finished" }, checkpoint: { job: "r42" } },
		]);
		const result = (await f.conversation.context(context)).messages.find((message) => message.role === "toolResult");
		expect(result).toMatchObject({
			details: { job: "r42" },
			content: [
				{ type: "text", text: "External result" },
				{ type: "text", text: "<runtime>\n[info] Job submitted\n</runtime>" },
			],
		});
	} finally {
		await f.runtime.close(context);
	}
});

test("a timed tool park includes its wait in the reported duration", async () => {
	let clock = 10000;
	const f = await start(
		[
			defineTool({
				name: "timer",
				description: "Wait for a deadline",
				parameters: Type.Object({}),
				async execute(_args, api) {
					return api.wake ? { output: [] } : { kind: "sleep", until: api.now() + 450 };
				},
			}),
		],
		[],
		() => clock,
	);
	try {
		await sleeping(f);
		clock += 450;
		f.runtime.resume();
		await f.input.wait(context);
		expect(
			(await f.conversation.context(context)).messages.find((message) => message.role === "toolResult"),
		).toMatchObject({ durationMs: 450 });
	} finally {
		await f.runtime.close(context);
	}
});

test("aborting a parked tool calls its cleanup with the checkpoint and blocks new child work", async () => {
	const cleaned: unknown[] = [];
	const f = await start([
		defineTool({
			name: "external",
			description: "Wait for an external job",
			parameters: Type.Object({}),
			async execute() {
				return { kind: "sleep", signals: [Result.key("done")], checkpoint: "external-id" };
			},
			async cancel(_args, api, ctx) {
				cleaned.push([api.checkpoint, api.wake]);
				expect(() => api.executeTool("external", {}, ctx)).toThrow("cannot start");
			},
		}),
	]);
	try {
		const task = await sleeping(f);
		await f.conversation.abort(context);
		expect(cleaned).toEqual([["external-id", undefined]]);
		expect((await f.runtime.getTask(task.id, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "aborted" },
		});
	} finally {
		await f.runtime.close(context);
	}
});

test.each(["wake", "abort"] as const)(
	"a removed parked tool settles on %s without another invocation",
	async (action) => {
		let runs = 0;
		const f = await start([
			defineTool({
				name: "removed-job",
				description: "Wait for a removable service",
				parameters: Type.Object({}),
				async execute() {
					runs++;
					return { kind: "sleep", signals: [Result.key("done")], checkpoint: "external-job" };
				},
			}),
		]);
		try {
			const task = await sleeping(f);
			const installed = f.registry.snapshot().extension("jobs");
			if (!installed) throw new Error("The extension was not installed");
			f.registry.uninstall(installed);
			if (action === "wake") await f.runtime.signal(task.id, Result, "done", "ready", context);
			else await f.conversation.abort(context);
			expect(await f.input.wait(context)).toMatchObject(
				action === "wake" ? { status: "done" } : { status: "unanswered", reason: "aborted" },
			);
			expect(runs).toBe(1);
			expect((await f.runtime.getTask(task.id, context))?.state).toMatchObject({
				status: "terminal",
				outcome: { status: action === "wake" ? "failed" : "aborted" },
			});
			const results = (await f.conversation.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is);
			expect(results).toHaveLength(1);
			expect(results[0]?.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
			expect(results[0]?.data?.diagnostics).toEqual([
				expect.objectContaining({ code: action === "wake" ? "tool_unavailable" : "aborted" }),
			]);
			expect(f.reports).toHaveLength(1);
			expect(f.reports[0]?.error).toBeInstanceOf(Error);
			expect(String(f.reports[0]?.error)).toContain(action === "wake" ? "cannot run again" : "was not cancelled");
		} finally {
			await f.runtime.close(context);
		}
	},
);

test("a parked tool's failing cancellation still settles its task and releases the live slot", async () => {
	const cancelled: unknown[] = [];
	const f = await start([
		defineTool({
			name: "cleanup-failure",
			description: "Wait for work whose cleanup fails",
			parameters: Type.Object({}),
			async execute() {
				return { kind: "sleep", signals: [Result.key("done")], checkpoint: { job: "retained" } };
			},
			async cancel(_args, api) {
				cancelled.push(api.checkpoint);
				throw new Error("The external cleanup service is unavailable");
			},
		}),
	]);
	try {
		const task = await sleeping(f);
		await f.conversation.abort(context);
		expect(await f.input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect(cancelled).toEqual([{ job: "retained" }]);
		expect(f.reports).toHaveLength(1);
		expect(f.reports[0]).toMatchObject({
			kind: "extension_error",
			extension: "jobs",
			error: { message: "The external cleanup service is unavailable" },
		});
		expect((await f.runtime.getTask(task.id, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "aborted" },
		});
		await f.runtime.waitForIdle(context);
		expect((await f.runtime.snapshot(LiveDoc, f.conversation.id, context))?.tools).toBeUndefined();
	} finally {
		await f.runtime.close(context);
	}
});

test("a parked tool without a cancellation handler still settles when its conversation is aborted", async () => {
	const f = await start([
		defineTool({
			name: "no-cleanup",
			description: "Wait without an external cleanup operation",
			parameters: Type.Object({}),
			async execute() {
				return { kind: "sleep", signals: [Result.key("done")] };
			},
		}),
	]);
	try {
		const task = await sleeping(f);
		await f.conversation.abort(context);
		expect(await f.input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect((await f.runtime.getTask(task.id, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "aborted" },
		});
		await f.runtime.waitForIdle(context);
		expect((await f.runtime.snapshot(LiveDoc, f.conversation.id, context))?.tools).toBeUndefined();
		expect(f.reports).toEqual([]);
	} finally {
		await f.runtime.close(context);
	}
});

test("a cancellation handler's pending details settle before its tool task ends", async () => {
	let pending: Promise<void> | undefined;
	const f = await start([
		defineTool({
			name: "cleanup-details",
			description: "Report external cleanup progress",
			parameters: Type.Object({}),
			async execute() {
				return { kind: "sleep", signals: [Result.key("done")] };
			},
			async cancel(_args, api, ctx) {
				await api.details({ cleanup: "started" }, ctx);
				pending = api.details({ cleanup: "finished" }, ctx);
				pending.catch(() => {});
			},
		}),
	]);
	try {
		const task = await sleeping(f);
		await f.conversation.abort(context);
		expect(await f.input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		if (!pending) throw new Error("Cancellation did not report its details");
		await expect(pending).resolves.toBeUndefined();
		expect((await f.runtime.getTask(task.id, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "aborted" },
		});
		await f.runtime.waitForIdle(context);
		expect(f.reports).toEqual([]);
	} finally {
		await f.runtime.close(context);
	}
});

test("a tool cannot park on an independently owned conversation task", async () => {
	const independent = defineTask<null, { phase: "finish" }, string>({
		name: "independent-job",
		version: 1,
		initial: () => ({ phase: "finish" }),
		phases: {
			finish: (_task, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "independent" } }), ctx),
		},
		abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	let foreign: TaskId | undefined;
	const f = await start(
		[
			defineTool({
				name: "foreign-wait",
				description: "Try to join an independently owned task",
				parameters: Type.Object({}),
				async execute(_args, api, ctx) {
					foreign = await api.createTask(independent, null, { ownership: { kind: "conversation" } }, ctx);
					return { kind: "wait", on: [foreign], policy: "allSettled" };
				},
			}),
		],
		[],
		undefined,
		[{ name: "independent-jobs", tasks: [independent] }],
	);
	try {
		expect(await f.input.wait(context)).toMatchObject({ status: "done" });
		await f.runtime.waitForIdle(context);
		const results = (await f.conversation.entries({}, 20, undefined, context)).items.filter(ToolResultEntry.is);
		expect(results).toHaveLength(1);
		expect(results[0]?.data?.diagnostics).toContainEqual(
			expect.objectContaining({ code: "invalid_park", message: expect.stringContaining("is not owned by the call") }),
		);
		if (foreign === undefined) throw new Error("The independent task was not admitted");
		expect((await f.runtime.getTask(foreign, context))?.state.outcome).toEqual({
			status: "completed",
			result: "independent",
		});
		expect(f.reports).toEqual([]);
	} finally {
		await f.runtime.close(context);
	}
});

test.each(["signal", "uninstall"] as const)("a gate is re-evaluated after %s before a tool can run", async (action) => {
	let ran = 0,
		gates = 0;
	const f = await start(
		[
			defineTool({
				name: "guarded",
				description: "Run after approval",
				parameters: Type.Object({}),
				async execute() {
					ran++;
					return { output: [] };
				},
			}),
		],
		[
			hook(ToolTask, {
				async beforeTool(_call, api, ctx) {
					gates++;
					return (await api.readSignal(Result, "approved", ctx))
						? undefined
						: { sleep: { signals: [Result.key("approved")] } };
				},
			}),
		],
	);
	try {
		const task = await sleeping(f, "call");
		await vi.waitFor(() => expect(f.runtime.wake().active).toBe(false));
		expect(ran).toBe(0);
		if (action === "signal") await f.runtime.signal(task.id, Result, "approved", "yes", context);
		else {
			f.registry.install(
				defineExtension({
					name: "jobs",
					tools: [
						defineTool({
							name: "guarded",
							description: "Run after approval",
							parameters: Type.Object({}),
							async execute() {
								ran++;
								return { output: [] };
							},
						}),
					],
				}),
			);
			expect(f.runtime.wake()).toEqual({ active: true });
		}
		await f.input.wait(context);
		expect(ran).toBe(1);
		expect(gates).toBe(action === "signal" ? 2 : 1);
	} finally {
		await f.runtime.close(context);
	}
});

test("nonblocking nested calls survive their parent parking and are reused by key", async () => {
	const seen: number[] = [];
	const parent = defineTool({
		name: "parent",
		description: "Coordinate a child",
		parameters: Type.Object({}),
		async execute(_args, api, ctx) {
			const child = await api.executeTool("child", {}, ctx, { key: "item", wait: false });
			seen.push(child.taskId);
			if (!api.wake) return { kind: "wait", on: [child.taskId], policy: "allSettled" };
			return { output: [{ type: "text", text: String((await child.result(ctx)).structuredOutput) }] };
		},
	});
	const child = defineTool({
		name: "child",
		description: "Wait for a result",
		parameters: Type.Object({}),
		async execute(_args, api, ctx) {
			const result = await api.readSignal(Result, "child", ctx);
			return result?.kind === "value"
				? { output: [{ type: "text", text: result.value }] }
				: { kind: "sleep", signals: [Result.key("child")] };
		},
	});
	const f = await start([parent, child]);
	try {
		const task = await sleeping(f);
		await vi.waitFor(() => expect(f.runtime.wake().active).toBe(false));
		await f.runtime.signal(task.id, Result, "child", "Nested result", context);
		await f.input.wait(context);
		expect(seen).toHaveLength(2);
		expect(seen[0]).toBe(seen[1]);
		expect(JSON.stringify((await f.conversation.context(context)).messages)).toContain("Nested result");
	} finally {
		await f.runtime.close(context);
	}
});

test("a tool can park on a keyed child task without creating it again after wake", async () => {
	const Child = defineTask<null, { phase: "done" }, null>({
		name: "jobs.child",
		version: 1,
		initial: () => ({ phase: "done" }),
		phases: {
			done: (_task, api, ctx) =>
				api.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
		},
		abort: (_task, api, ctx) => api.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	const ids: number[] = [];
	const f = await start(
		[
			defineTool({
				name: "coordinate",
				description: "Coordinate work",
				parameters: Type.Object({}),
				async execute(_args, api, ctx) {
					const id = await api.createTask(
						Child,
						null,
						{ ownership: { kind: "task", taskId: api.taskId }, key: "child" },
						ctx,
					);
					ids.push(id);
					return api.wake ? { output: [] } : { kind: "wait", on: [id], policy: "allSettled" };
				},
			}),
		],
		[],
		undefined,
		[defineExtension({ name: "children", tasks: [Child] })],
	);
	try {
		await f.input.wait(context);
		expect(ids).toHaveLength(2);
		expect(ids[0]).toBe(ids[1]);
	} finally {
		await f.runtime.close(context);
	}
});

test("a gate that sleeps after a registry publication is immediately re-evaluated", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let passes = 0;
	const f = await start(
		[
			defineTool({
				name: "gated",
				description: "Run gated work",
				parameters: Type.Object({}),
				async execute() {
					return { output: [] };
				},
			}),
		],
		[
			hook(ToolTask, {
				async beforeTool() {
					passes++;
					if (passes > 1) return undefined;
					entered.resolve();
					await release.promise;
					return { sleep: { signals: [Result.key("not-delivered")] } };
				},
			}),
		],
	);
	try {
		await entered.promise;
		f.registry.install(defineExtension({ name: "new-capabilities" }));
		release.resolve();
		await vi.waitFor(() => expect(passes).toBe(2), { timeout: 800 });
		expect(await f.input.wait(context)).toMatchObject({ status: "done" });
	} finally {
		release.resolve();
		await f.runtime.close(context);
	}
});

test.each([false, true])("a wrapper must return its base's park object unchanged (cloned: %s)", async (clone) => {
	const tool = defineTool({
		name: "wrapped",
		description: "Wait for a wrapped job",
		parameters: Type.Object({}),
		async execute(_args, api, ctx) {
			return (await api.readSignal(Result, "done", ctx))
				? { output: [] }
				: { kind: "sleep", signals: [Result.key("done")] };
		},
	});
	const wrapper = defineExtension({
		name: "wrapping",
		wraps: [
			wrapTool(tool, (base) => ({
				...base,
				async execute(args, api, ctx) {
					const value = await base.execute(args, { ...api }, ctx);
					return clone && value.kind === "sleep" ? { ...value } : value;
				},
			})),
		],
	});
	const f = await start([tool], [], undefined, [wrapper]);
	try {
		if (!clone) await f.runtime.signal((await sleeping(f)).id, Result, "done", "ready", context);
		await f.input.wait(context);
		const message = (await f.conversation.context(context)).messages.find((message) => message.role === "toolResult");
		expect(message).toMatchObject({ isError: clone });
		if (clone) expect(JSON.stringify(message)).toContain("a wrapper returned a park its base did not return");
	} finally {
		await f.runtime.close(context);
	}
});

test("untyped tools cannot return an unknown park kind or mix parking with a result", async () => {
	for (const field of ["kind", "output", "structuredOutput", "isError", "details", "diagnostics", "usage", "control"]) {
		const malformed: ToolPark = { kind: "sleep", until: 1 };
		Object.defineProperty(malformed, field, { value: field === "kind" ? "unknown" : undefined, enumerable: true });
		const f = await start([
			defineTool({
				name: "invalid",
				description: "Return an invalid external value",
				parameters: Type.Object({}),
				async execute() {
					return malformed;
				},
			}),
		]);
		try {
			expect(await f.input.wait(context)).toMatchObject({ status: "done" });
			const results = (await f.conversation.entries({}, 10, undefined, context)).items.filter(ToolResultEntry.is);
			expect(results).toHaveLength(1);
			expect(results[0]?.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
			expect(results[0]?.data?.diagnostics).toContainEqual(expect.objectContaining({ code: "invalid_park" }));
			expect(JSON.stringify(results[0]?.model)).toContain(field === "kind" ? "kind is sleep or wait" : `has ${field}`);
		} finally {
			await f.runtime.close(context);
		}
	}
});

test("two execution wrappers preserve their base's park across an API spread", async () => {
	const tool = defineTool({
		name: "wrapped-twice",
		description: "Resume a wrapped external job",
		parameters: Type.Object({}),
		async execute(_args, api, ctx) {
			return (await api.readSignal(Result, "done", ctx))
				? { output: [{ type: "text" as const, text: "Ready" }] }
				: { kind: "sleep", signals: [Result.key("done")] };
		},
	});
	const order: string[] = [];
	const wrappers = ["inside", "outside"].map((name) =>
		defineExtension({
			name,
			wraps: [
				wrapTool(tool, (base) => ({
					...base,
					async execute(args, api, ctx) {
						order.push(name);
						return base.execute(args, { ...api }, ctx);
					},
				})),
			],
		}),
	);
	const f = await start([tool], [], undefined, wrappers);
	try {
		const task = await sleeping(f);
		expect(order).toEqual(["outside", "inside"]);
		await f.runtime.signal(task.id, Result, "done", "ready", context);
		expect(await f.input.wait(context)).toMatchObject({ status: "done" });
		expect(order).toEqual(["outside", "inside", "outside", "inside"]);
		expect(f.reports).toEqual([]);
		const result = (await f.conversation.context(context)).messages.find((message) => message.role === "toolResult");
		expect(result).toMatchObject({ isError: false, content: [{ type: "text", text: "Ready" }] });
	} finally {
		await f.runtime.close(context);
	}
});

test("reopening an interrupted unsafe caller abandons all of its parked children in one pass", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-unsafe-children-")),
		path = join(directory, "session.sqlite");
	const registry = createRegistry(),
		models = createModels(),
		provider = fauxProvider();
	models.setProvider(provider.provider);
	const started = Promise.withResolvers<void>(),
		blocked = Promise.withResolvers<void>();
	let children: TaskId[] = [],
		cancelled = 0;
	registry.install(
		defineExtension({
			name: "jobs",
			tools: [
				defineTool({
					name: "parent",
					description: "Start two external jobs",
					parameters: Type.Object({}),
					async execute(_args, api, ctx) {
						const handles = await Promise.all(
							["first", "second"].map((key) => api.executeTool("child", {}, ctx, { key, wait: false })),
						);
						children = handles.map((handle) => handle.taskId);
						started.resolve();
						await awaitWithContext(blocked.promise, ctx);
						return { output: [] };
					},
				}),
				defineTool({
					name: "child",
					description: "An external job",
					parameters: Type.Object({}),
					async execute() {
						return { kind: "sleep", signals: [Result.key("done")] };
					},
					async cancel() {
						cancelled++;
					},
				}),
			],
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("parent", {}, { id: "parent" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Recovered"),
	]);
	let runtime = await Runtime.open(await openNodeSqliteStorage(path), { models, registry }, context);
	try {
		const root = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		const input = await root.submit({ type: "input", content: "Start both jobs" }, context);
		await started.promise;
		await vi.waitFor(async () =>
			expect(
				(await runtime.inspect(context)).tasks.filter(
					(task) => children.includes(task.record.id) && task.record.state.status === "sleeping",
				),
			).toHaveLength(2),
		);
		await runtime.close(context);
		runtime = await Runtime.open(await openNodeSqliteStorage(path), { models, registry }, context);
		runtime.resume();
		expect(await (await runtime.submission(input.id, context))!.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		for (const id of children)
			expect((await runtime.getTask(id, context))?.state).toMatchObject({
				status: "terminal",
				outcome: { status: "aborted" },
			});
		expect(cancelled).toBe(2);
	} finally {
		blocked.resolve();
		await runtime.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test.each(
	(["admission", "execution"] as const).flatMap((stage) =>
		[Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5].map((until) => ({ stage, until })),
	),
)("an invalid $stage deadline $until settles the call without parking it", async ({ stage, until }) => {
	let executed = 0;
	const f = await start(
		[
			defineTool({
				name: "deadline-check",
				description: "Run after admission",
				parameters: Type.Object({}),
				async execute() {
					executed++;
					return stage === "execution" ? { kind: "sleep", until } : { output: [] };
				},
			}),
		],
		[
			hook(ToolTask, {
				beforeTool() {
					return stage === "admission" ? { sleep: { until } } : undefined;
				},
			}),
		],
	);
	try {
		expect(await f.input.wait(context)).toMatchObject({ status: "done" });
		expect(executed).toBe(stage === "admission" ? 0 : 1);
		const results = (await f.conversation.entries({}, 20, undefined, context)).items.filter(ToolResultEntry.is);
		expect(results).toHaveLength(1);
		expect(results[0]?.data?.diagnostics).toContainEqual(expect.objectContaining({ code: "invalid_park" }));
		expect(results[0]?.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
		expect((await f.runtime.snapshot(LiveDoc, f.conversation.id, context))?.tools).toBeUndefined();
	} finally {
		await f.runtime.close(context);
	}
});
