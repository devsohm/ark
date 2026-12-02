import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@ark/ai";
import { CodemodeSandboxBase } from "@ark/codemode/portable";
import { BACKGROUND_CONTEXT as context, withAbortSignal, withoutAbortSignal } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { Type } from "typebox";
import { type CodemodeToolOptions, createCodemodeExtension } from "../src/codemode/index.ts";
import { CodemodeRunDoc } from "../src/codemode/codemode.ts";
import { createRegistry, defineTask, defineTool, Runtime, MemoryStorage, ToolResultEntry } from "../src/index.ts";

type Launcher = ConstructorParameters<typeof CodemodeSandboxBase>[1];
async function fixture(launch: Launcher, detachSignal = false, globals: CodemodeToolOptions["globals"] = []) {
	const sandbox = new CodemodeSandboxBase({}, launch),
		registry = createRegistry(),
		models = createModels(),
		provider = fauxProvider();
	models.setProvider(provider.provider);
	const extension = createCodemodeExtension({ sandbox, models: false, globals });
	registry.install(
		detachSignal
			? {
					...extension,
					tools: extension.tools?.map((tool) => ({
						...tool,
						execute: (args, api, ctx) => tool.execute(args, api, withoutAbortSignal(ctx)),
					})),
				}
			: extension,
	);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, settings: { compaction: { enabled: false } } },
		context,
	);
	const conversation = await runtime.root(context, {
		agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
	});
	return {
		sandbox,
		runtime,
		registry,
		conversation,
		async run() {
			provider.setResponses([
				fauxAssistantMessage([fauxToolCall("codemode", { code: "return null;" })], { stopReason: "toolUse" }),
				fauxAssistantMessage("Finished"),
			]);
			expect(
				await (await conversation.submit({ type: "input", content: "Run the script" }, context)).wait(context),
			).toMatchObject({ status: "done" });
			const entry = (await conversation.entries({}, 100, undefined, context)).items.find(ToolResultEntry.is);
			if (entry === undefined) throw new Error("No script result was committed");
			return entry;
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
			await sandbox.close();
		},
	};
}

test.each([
	{
		name: "unknown-global",
		target: "global",
		global: "notRegistered",
		args: undefined,
		error: "Unknown global notRegistered",
	},
	{
		name: "tool-description",
		target: "global",
		global: "describeTool",
		args: "{}",
		error: "describeTool() expects a tool name",
	},
	{
		name: "namespace-description",
		target: "global",
		global: "describeNamespace",
		args: "{}",
		error: "describeNamespace() expects a namespace name",
	},
	{
		name: "search",
		target: "global",
		global: "searchTools",
		args: "{}",
		error: "searchTools() expects a query string",
	},
] as const)(
	"a custom sandbox receives a durable error result for $name and can finish normally",
	async ({ target, global, args, error }) => {
		const replies: { ok: boolean; payload: string | undefined }[] = [];
		await using app = await fixture((_data, events) => {
			queueMicrotask(() => {
				events.message({ type: "started", fingerprint: "test-vm-v1" });
				events.message({ type: "call", id: 1, target, name: global, args });
				events.message({ type: "idle", seq: 0, issued: 1 });
			});
			return {
				async stop() {},
				post(message) {
					replies.push({ ok: message.ok, payload: message.payload });
					events.message({ type: "done", ok: true, value: JSON.stringify("Recovered"), writes: "[]" });
				},
			};
		});
		const entry = await app.run();
		expect(replies).toEqual([{ ok: false, payload: error }]);
		expect(entry.model?.[0]).toMatchObject({
			role: "toolResult",
			isError: false,
		});
		const result = entry.model?.[0];
		if (result?.role !== "toolResult") throw new Error("The script result is not a tool message");
		expect(result.content).toContainEqual({ type: "text", text: expect.stringContaining("Recovered") });
		if (entry.byTaskId === undefined) throw new Error("The script result has no task");
		expect(await app.runtime.getTask(entry.byTaskId, context)).toMatchObject({
			state: { status: "terminal", outcome: { status: "completed", result: { kind: "model", entryId: entry.id } } },
		});
	},
);

test("an independently closed sandbox becomes a committed tool error when no caller signal is attached", async () => {
	await using app = await fixture((_data, events) => {
		queueMicrotask(() => events.failure({ kind: "aborted", message: "Worker closed independently" }));
		return { async stop() {}, post() {} };
	}, true);
	const entry = await app.run();
	expect(entry.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
	expect(entry.data?.diagnostics).toContainEqual(
		expect.objectContaining({ message: expect.stringContaining("sandbox was closed while the script ran") }),
	);
	expect(await app.runtime.conversation(app.conversation.id, context)).toBeDefined();
});

test("a restarted script that failed before its first host call keeps its script failure", async () => {
	let launches = 0;
	await using app = await fixture((_data, events) => {
		const first = ++launches === 1;
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "empty-replay-v1" });
			if (first) events.failure({ kind: "aborted", message: "Restart before any host call" });
			else
				events.message({
					type: "done",
					ok: false,
					error: JSON.stringify({ name: "Error", message: "Script failed before its first call" }),
					during: { seq: 0, issued: 0 },
				});
		});
		return {
			async stop() {},
			post() {
				throw new Error("This script made no calls");
			},
		};
	});
	app.registry.install({
		name: "restart-empty-script",
		wraps: [
			{
				kind: "tool",
				tool: "codemode",
				wrap: (original) => ({
					...original,
					async execute(args, api, ctx) {
						await expect(original.execute(args, api, withoutAbortSignal(ctx))).rejects.toThrow(
							"sandbox was closed while the script ran",
						);
						return original.execute(args, api, ctx);
					},
				}),
			},
		],
	});
	const result = await app.run();
	expect(launches).toBe(2);
	expect(result.model?.[0]).toMatchObject({
		role: "toolResult",
		isError: true,
		content: expect.arrayContaining([
			{ type: "text", text: expect.stringContaining("Script failed before its first call") },
		]),
	});
	expect(result.model?.[0]?.content).not.toContainEqual({
		type: "text",
		text: expect.stringContaining("different path"),
	});
});

test("a custom sandbox's non-JSON tool arguments are rejected before tool execution", async () => {
	const replies: boolean[] = [];
	let executions = 0;
	await using app = await fixture((_data, events) => {
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "custom-arguments-v1" });
			events.message({ type: "call", id: 1, target: "tool", name: "unused", args: "{}" });
			events.message({ type: "idle", seq: 0, issued: 1 });
		});
		return {
			async stop() {},
			post(message) {
				replies.push(message.ok);
				events.message({ type: "done", ok: true, value: JSON.stringify("Handled the refusal"), writes: "[]" });
			},
		};
	});
	app.registry.install({
		name: "typed-custom-call",
		tools: [
			defineTool({
				name: "unused",
				description: "Accept an object",
				parameters: Type.Object({}),
				async execute() {
					executions++;
					return { output: [{ type: "text", text: "Executed" }] };
				},
			}),
		],
	});
	const start = app.sandbox.start.bind(app.sandbox),
		patch = vi.spyOn(app.sandbox, "start").mockImplementation((code, options) =>
			start(code, {
				...options,
				onCall: (call) => options.onCall({ ...call, args: Symbol("unserializable") }),
			}),
		);
	try {
		const result = await app.run();
		expect(replies).toEqual([]);
		expect(executions).toBe(0);
		expect(result.model?.[0]).toMatchObject({
			role: "toolResult",
			isError: true,
			content: expect.arrayContaining([{ type: "text", text: expect.stringContaining("unused(") }]),
		});
	} finally {
		patch.mockRestore();
	}
});

test("cancellation after saving the start record prevents the sandbox from launching", async () => {
	let launched = 0;
	await using app = await fixture(() => {
		launched++;
		return { async stop() {}, post() {} };
	});
	const controller = new AbortController();
	app.registry.install({
		name: "cancel-after-start-record",
		wraps: [
			{
				kind: "tool",
				tool: "codemode",
				wrap: (original) => ({
					...original,
					execute: (args, api, ctx) =>
						original.execute(
							args,
							{
								...api,
								async commit(fn, call) {
									const value = await api.commit(fn, call);
									controller.abort(new Error("Cancelled before the sandbox starts"));
									return value;
								},
							},
							withAbortSignal(controller.signal, ctx),
						),
				}),
			},
		],
	});
	const entry = await app.run();
	expect(launched).toBe(0);
	expect(entry.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
	expect(entry.data?.diagnostics).toContainEqual(
		expect.objectContaining({ message: expect.stringContaining("Cancelled before the sandbox starts") }),
	);
});

test("reentrant sandbox notifications retain the first replay disagreement", async () => {
	let launches = 0,
		effects = 0;
	await using app = await fixture(
		(_data, events) => {
			const first = ++launches === 1;
			queueMicrotask(() => {
				events.message({ type: "started", fingerprint: "reentrant-replay-v1" });
				events.message({
					type: "call",
					id: 1,
					target: first ? "global" : "tool",
					name: first ? "one" : "other",
					args: "{}",
				});
				if (first) events.message({ type: "idle", seq: 0, issued: 1 });
			});
			return {
				async stop() {},
				post() {
					if (!first) throw new Error("A replay disagreement must receive no result");
					events.failure({ kind: "aborted", message: "Restart after the result was stored" });
				},
			};
		},
		false,
		[
			{
				name: "one",
				async execute() {
					effects++;
					return 7;
				},
			},
		],
	);
	app.registry.install({
		name: "restart-reentrant-script",
		wraps: [
			{
				kind: "tool",
				tool: "codemode",
				wrap: (original) => ({
					...original,
					async execute(args, api, ctx) {
						await expect(original.execute(args, api, withoutAbortSignal(ctx))).rejects.toThrow(
							"sandbox was closed while the script ran",
						);
						return original.execute(args, api, ctx);
					},
				}),
			},
		],
	});
	const start = app.sandbox.start.bind(app.sandbox),
		patch = vi.spyOn(app.sandbox, "start").mockImplementation((code, options) =>
			start(code, {
				...options,
				onCall(call) {
					if (launches === 1) options.onCall(call);
					else
						options.onCall({
							...call,
							args: {
								toJSON() {
									options.onIdle?.(0, 99);
									return {};
								},
							},
						});
				},
			}),
		);
	try {
		const result = await app.run();
		expect(launches).toBe(2);
		expect(effects).toBe(1);
		expect(result.model?.[0]).toMatchObject({
			role: "toolResult",
			isError: true,
			content: [{ type: "text", text: expect.stringContaining("its first run made 99 calls, where it had made 1") }],
		});
	} finally {
		patch.mockRestore();
	}
});

test.each([false, true])("a keyed task collision preserves the existing child after interruption=%s", async (retry) => {
	const child = defineTask<null, { phase: "run" }, null>({
		name: "code-key-owner",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: (_task, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
		},
		abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	let attempts = 0;
	await using app = await fixture((_data, events) => {
		const interrupt = retry && ++attempts === 1;
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "test-vm-v1" });
			if (interrupt) {
				events.failure({ kind: "aborted", message: "VM stopped before admitting calls" });
				return;
			}
			events.message({ type: "call", id: 1, target: "tool", name: "codemode", args: "{}" });
			events.message({ type: "idle", seq: 0, issued: 1 });
		});
		return { async stop() {}, post() {} };
	});
	let existing: Awaited<ReturnType<typeof app.runtime.getTask>> | undefined;
	app.registry.install({
		name: "reserve-code-call-key",
		tasks: [child],
		wraps: [
			{
				kind: "tool",
				tool: "codemode",
				wrap: (original) => ({
					...original,
					async execute(args, api, ctx) {
						const id = await api.createTask(
							child,
							null,
							{ key: "c1", ownership: { kind: "task", taskId: api.taskId } },
							ctx,
						);
						existing = await api.getTask(id, ctx);
						if (retry)
							await expect(original.execute(args, api, withoutAbortSignal(ctx))).rejects.toThrow(
								"sandbox was closed while the script ran",
							);
						return original.execute(args, api, ctx);
					},
				}),
			},
		],
	});
	const entry = await app.run();
	expect(entry.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
	const result = entry.model?.[0];
	if (result?.role !== "toolResult") throw new Error("The key collision has no committed tool result");
	expect(result.content).toContainEqual({
		type: "text",
		text: expect.stringContaining("another tool or other arguments"),
	});
	if (existing === undefined) throw new Error("The original child was not created");
	expect(await app.runtime.getTask(existing.id, context)).toMatchObject({ kind: child.definition.name, input: null });
});

test("a nested cancellation remains observable when a host listener suppresses the abort event", async () => {
	const controller = new AbortController(),
		reason = new Error("Nested work cancelled the script");
	await using app = await fixture((_data, events) => {
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "test-vm-v1" });
			events.message({ type: "call", id: 1, target: "tool", name: "cancel_script", args: "{}" });
			events.message({ type: "idle", seq: 0, issued: 1 });
		});
		return { async stop() {}, post() {} };
	});
	app.registry.install({
		name: "cancel-during-nested-call",
		tools: [
			defineTool({
				name: "cancel_script",
				description: "Cancel this invocation",
				parameters: Type.Object({}),
				async execute() {
					controller.abort(reason);
					throw reason;
				},
			}),
		],
		wraps: [
			{
				kind: "tool",
				tool: "codemode",
				wrap: (original) => ({
					...original,
					execute: (args, api, ctx) => {
						const call = withAbortSignal(controller.signal, ctx);
						// An earlier listener can suppress delivery while the real signal still becomes aborted.
						call.abortSignal?.addEventListener("abort", (event) => event.stopImmediatePropagation());
						return original.execute(args, api, call);
					},
				}),
			},
		],
	});
	const entry = await app.run();
	expect(entry.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
	const result = entry.model?.[0];
	if (result?.role !== "toolResult") throw new Error("Cancellation has no committed tool result");
	expect(result.content, JSON.stringify(entry)).toContainEqual({
		type: "text",
		text: expect.stringContaining(reason.message),
	});
	expect(await app.runtime.conversation(app.conversation.id, context)).toBeDefined();
});

test("a sandbox model call with malformed arguments cannot invoke an unavailable model tool", async () => {
	const replies: { ok: boolean; payload: string | undefined }[] = [];
	await using app = await fixture((_data, events) => {
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "test-vm-v1" });
			events.message({ type: "call", id: 1, target: "global", name: "models.classify", args: "{}" });
			events.message({ type: "idle", seq: 0, issued: 1 });
		});
		return {
			async stop() {},
			post(message) {
				replies.push({ ok: message.ok, payload: message.payload });
				events.message({ type: "done", ok: true, value: JSON.stringify("Recovered"), writes: "[]" });
			},
		};
	});
	const entry = await app.run();
	expect(replies).toEqual([{ ok: false, payload: expect.stringContaining("models.classify") }]);
	expect(entry.model?.[0]).toMatchObject({ role: "toolResult", isError: false });
	const result = entry.model?.[0];
	if (result?.role !== "toolResult") throw new Error("The failed script must have a tool result");
	expect(result.content).toContainEqual({
		type: "text",
		text: expect.stringContaining("Recovered"),
	});
	expect(await app.runtime.conversation(app.conversation.id, context)).toBeDefined();
});

test("a sandbox that finishes during one host call does not launch later admitted calls", async () => {
	const effects: string[] = [];
	let finish = () => {};
	await using app = await fixture(
		(_data, events) => {
			finish = () =>
				events.message({ type: "done", ok: true, value: JSON.stringify("Early completion"), writes: "[]" });
			queueMicrotask(() => {
				events.message({ type: "started", fingerprint: "owned-runtime-v1" });
				events.message({ type: "call", id: 1, target: "global", name: "finish_now", args: "{}" });
				events.message({ type: "call", id: 2, target: "global", name: "later", args: "{}" });
				events.message({ type: "idle", seq: 0, issued: 2 });
			});
			return {
				async stop() {},
				post() {
					throw new Error("A finished VM must receive no delivery");
				},
			};
		},
		false,
		[
			{
				name: "finish_now",
				async execute() {
					effects.push("first");
					finish();
					return null;
				},
			},
			{
				name: "later",
				async execute() {
					effects.push("later");
					return null;
				},
			},
		],
	);
	const entry = await app.run();
	expect(effects).toEqual(["first"]);
	expect(entry.model?.[0]).toMatchObject({ isError: false });
	expect(entry.model?.[0]?.content).toContainEqual({ type: "text", text: "Early completion" });
});

test("a result saved during execution is not overwritten by sandbox completion", async () => {
	let save = async () => {};
	let stored: unknown;
	await using app = await fixture((_data, events) => {
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "saved-result-v1" });
			void save().then(() =>
				events.message({ type: "done", ok: true, value: JSON.stringify("later computation"), writes: "[]" }),
			);
		});
		return { async stop() {}, post() {} };
	});
	app.registry.install({
		name: "saved-code-result",
		wraps: [
			{
				kind: "tool",
				tool: "codemode",
				wrap: (original) => ({
					...original,
					async execute(args, api, ctx) {
						save = () =>
							api.commit(async (tx) => {
								(await tx.doc(CodemodeRunDoc, api.taskId)).result = {
									output: [{ type: "text", text: "committed answer" }],
									isError: false,
									details: { calls: [] },
								};
							}, ctx);
						try {
							return await original.execute(args, api, ctx);
						} finally {
							stored = (await api.snapshot(CodemodeRunDoc, api.taskId, ctx))?.result;
						}
					},
				}),
			},
		],
	});
	const entry = await app.run();
	expect(stored).toEqual({
		output: [{ type: "text", text: "committed answer" }],
		isError: false,
		details: { calls: [] },
	});
	expect(entry.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
	expect(entry.data?.diagnostics).toContainEqual(expect.objectContaining({ message: "Cannot use a settled overlay" }));
});

test("resetting a task's saved code state during sandbox startup still retains its completed result", async () => {
	let reset = async () => {};
	await using app = await fixture((_data, events) => {
		queueMicrotask(() => {
			void reset().then(() => {
				events.message({ type: "started", fingerprint: "reset-start-v1" });
				events.message({ type: "done", ok: true, value: JSON.stringify("Completed after reset"), writes: "[]" });
			});
		});
		return {
			async stop() {},
			post() {
				throw new Error("The script made no host calls");
			},
		};
	});
	app.registry.install({
		name: "reset-sandbox-start",
		wraps: [
			{
				kind: "tool",
				tool: "codemode",
				wrap: (original) => ({
					...original,
					execute(args, api, ctx) {
						reset = () =>
							api.commit(async (tx) => {
								delete (await tx.doc(CodemodeRunDoc, api.taskId)).start;
							}, ctx);
						return original.execute(args, api, ctx);
					},
				}),
			},
		],
	});
	const result = await app.run();
	expect(result.model?.[0]).toMatchObject({
		role: "toolResult",
		isError: false,
		content: expect.arrayContaining([{ type: "text", text: "Completed after reset" }]),
	});
	if (result.byTaskId === undefined) throw new Error("The completed script has no task");
	expect(await app.runtime.getTask(result.byTaskId, context)).toMatchObject({
		state: { status: "terminal", outcome: { status: "completed" } },
	});
});

test.each([
	{ suppress: false, pending: false },
	{ suppress: true, pending: false },
	{ suppress: false, pending: true },
])(
	"cancelling a replay preserves its earlier tool effect, suppress=$suppress pending=$pending",
	async ({ suppress, pending }) => {
		let launches = 0,
			effects = 0;
		const controller = new AbortController(),
			reason = new Error("Replay cancelled before its saved result was read");
		await using app = await fixture((_data, events) => {
			const first = ++launches === 1;
			queueMicrotask(() => {
				events.message({ type: "started", fingerprint: "cancelled-replay-v1" });
				if (first && pending) {
					events.failure({ kind: "aborted", message: "Restart before the first call" });
					return;
				}
				events.message({ type: "call", id: 1, target: "tool", name: "record_effect", args: "{}" });
				events.message({ type: "idle", seq: 0, issued: 1 });
			});
			return {
				async stop() {},
				post() {
					if (!first) throw new Error("A cancelled replay must receive no result");
					events.failure({ kind: "aborted", message: "Restart after the first result was stored" });
				},
			};
		});
		app.registry.install({
			name: "cancel-replayed-result",
			tools: [
				defineTool({
					name: "record_effect",
					description: "Record one effect",
					parameters: Type.Object({}),
					replay: "safe",
					async execute() {
						effects++;
						return { output: [{ type: "text", text: "Stored effect" }] };
					},
				}),
			],
			wraps: [
				{
					kind: "tool",
					tool: "codemode",
					wrap: (original) => ({
						...original,
						async execute(args, api, ctx) {
							await expect(original.execute(args, api, withoutAbortSignal(ctx))).rejects.toThrow(
								"sandbox was closed while the script ran",
							);
							const call = withAbortSignal(controller.signal, ctx);
							if (suppress) call.abortSignal?.addEventListener("abort", (event) => event.stopImmediatePropagation());
							const replay = new Proxy(api, {
								get(target, property) {
									const member: unknown = Reflect.get(target, property, target);
									if (typeof member !== "function") return member;
									if (pending && property === "snapshot")
										return async (...values: unknown[]) => {
											const value: unknown = await Reflect.apply(member, target, values);
											controller.abort(reason);
											return value;
										};
									if (!pending && property === "executeTool") controller.abort(reason);
									return member.bind(target);
								},
							});
							return original.execute(args, replay, call);
						},
					}),
				},
			],
		});
		const entry = await app.run();
		expect(launches).toBe(2);
		expect(effects).toBe(pending ? 0 : 1);
		expect(entry.model?.[0]).toMatchObject({ role: "toolResult", isError: true });
		expect(entry.data?.diagnostics).toContainEqual(
			expect.objectContaining({ message: expect.stringContaining(reason.message) }),
		);
	},
);
