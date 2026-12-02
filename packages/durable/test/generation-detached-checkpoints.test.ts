import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { SessionImpl } from "../src/session/session.ts";
import {
	AssistantEntry,
	createRegistry,
	defineTask,
	defineTool,
	GenerationTask,
	Runtime,
	hook,
	hookTask,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
	UserEntry,
	type GenerationCheckpoint,
} from "../src/index.ts";

async function fixture(mode: "ordinary" | "continue" | "terminate" | "review-yield" = "ordinary") {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	let reviews = 0,
		calls = 0,
		yields = 0;
	const reviewedTools: (readonly number[])[] = [];
	const Review = defineTask<null, { phase: "run" }, null>({
		name: "detached-review",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime, ctx) {
				reviews++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	registry.install({
		name: "detached-checkpoints",
		tasks: [Review],
		tools: [
			defineTool({
				name: "answer",
				description: "Return the answer",
				parameters: Type.Object({}),
				async execute() {
					calls++;
					return {
						output: [{ type: "text", text: "Tool answer" }],
						...(mode === "terminate" ? { control: { terminate: true } } : {}),
					};
				},
			}),
		],
		hooks: [
			hook(GenerationTask, {
				onYield() {
					if (mode === "continue" && yields++ === 0) return { kind: "continue", continue: "Further work" };
					if (mode === "review-yield") return { kind: "tasks", tasks: [hookTask(Review, null)] };
				},
				afterTools(_assistant, entries) {
					reviewedTools.push(entries);
				},
				afterRun() {
					return { tasks: [hookTask(Review, null)] };
				},
			}),
		],
	});
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry,
			settings: { compaction: { enabled: false } },
		},
		context,
	);
	const root = await runtime.root(context, {
		agent: {
			model: { provider: provider.provider.id, modelId: provider.getModel().id },
		},
	});
	async function seed(phase: "request" | "finish" | "yield" | "tools" | "abort-tools", run = false) {
		return root.commit(async (tx) => {
			const input = await tx.appendEntry(UserEntry, root.id, {
				model: [{ role: "user", content: "Continue the saved task", timestamp: 0 }],
			});
			const answer = await tx.appendEntry(AssistantEntry, root.id, {
				model: [fauxAssistantMessage([fauxToolCall("answer", {}, { id: "saved-call" })], { stopReason: "toolUse" })],
			});
			const checkpoint: GenerationCheckpoint =
				phase === "request"
					? {
							phase,
							attempt: 1,
							model: { provider: provider.provider.id, modelId: provider.getModel().id },
							thinkingLevel: "off",
							streamOptions: {},
							cutoff: input.id,
						}
					: phase === "finish"
						? {
								phase,
								run: { reason: "answer", first: input.id, answer: answer.id, last: answer.id },
							}
						: phase === "yield"
							? { phase, answer: answer.id, tasks: [] }
							: {
									phase: "tools",
									assistant: phase === "abort-tools" ? input.id : answer.id,
									tools: [],
									pending: ["saved-call"],
								};
			const task = await tx.createTask(
				{
					definition: {
						...GenerationTask.definition,
						initial: () => checkpoint,
					},
				},
				{},
				{ ownership: { kind: "conversation" } },
			);
			if (run) (await tx.doc(LiveDoc, root.id)).run = { taskId: task, inputs: [], turns: 0 };
			if (mode === "terminate")
				(await tx.doc(LiveDoc, root.id)).tools = [{ callId: "saved-call", name: "answer", status: "pending" }];
			return { task, answer: answer.id };
		}, context);
	}
	return {
		runtime,
		root,
		provider,
		registry,
		seed,
		reviewedTools,
		get reviews() {
			return reviews;
		},
		get calls() {
			return calls;
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
		},
	};
}

test.each(["finish", "yield"] as const)(
	"a saved %s checkpoint settles its answer without recreating missing live-run state",
	async (phase) => {
		await using app = await fixture();
		const saved = await app.seed(phase);
		app.runtime.resume();
		expect((await app.runtime.waitForTask(saved.task, context)).state.outcome).toEqual({
			status: "completed",
			result: { entryId: saved.answer },
		});
		await app.runtime.waitForIdle(context);
		expect((await app.runtime.snapshot(LiveDoc, app.root.id, context))?.run).toBeUndefined();
		expect(app.reviews).toBe(phase === "finish" ? 1 : 0);
		expect(app.provider.state.callCount).toBe(0);
	},
);

test.each([undefined, 1])(
	"a queued tool checkpoint recovers without a live tool card at turn limit %s",
	async (maxTurns) => {
		await using app = await fixture();
		if (maxTurns !== undefined) await app.root.configure({ maxTurns }, context);
		app.provider.setResponses([fauxAssistantMessage("Recovered answer")]);
		const saved = await app.seed("tools");
		app.runtime.resume();
		expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("completed");
		await app.runtime.waitForIdle(context);
		expect(app.calls).toBe(1);
		expect(app.reviewedTools).toEqual([[]]);
		expect(app.provider.state.callCount).toBe(1);
		const entries = (await app.root.entries({}, 100, undefined, context)).items;
		expect(entries.filter(ToolResultEntry.is)).toHaveLength(1);
		expect(entries.filter(AssistantEntry.is).flatMap((entry) => entry.model ?? [])).toContainEqual(
			expect.objectContaining({ content: [{ type: "text", text: "Recovered answer" }] }),
		);
	},
);

test("after-tools hooks omit a restored call that faulted before writing a result entry", async () => {
	await using app = await fixture();
	const saved = await app.seed("tools");
	const child = await app.root.commit(
		(tx) =>
			tx.createTask(
				ToolTask,
				{ kind: "model", assistant: saved.answer, callId: "saved-call" },
				{ ownership: { kind: "task", taskId: saved.task } },
			),
		context,
	);
	if (!(app.runtime instanceof SessionImpl)) throw new Error("The saved session is unavailable");
	await app.runtime.commitWith(async (tx) => {
		const call = await tx.task(child),
			generation = await tx.task(saved.task);
		if (!call || !generation) throw new Error("The saved tasks are missing");
		const { memos: _memos, ...terminal } = call;
		tx.setTask({
			...terminal,
			state: { status: "terminal", outcome: { status: "faulted", error: { message: "The call could not resume" } } },
		});
		tx.setTask({
			...generation,
			state: {
				status: "waiting",
				checkpoint: { phase: "tools", assistant: saved.answer, tools: [child], pending: [] },
				on: [child],
				policy: "allSettled",
			},
		});
		(await tx.doc(LiveDoc, app.root.id)).tools = [
			{ callId: "saved-call", name: "answer", taskId: child, status: "done" },
		];
	}, context);
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("completed");
	await app.runtime.waitForIdle(context);
	expect((await app.runtime.waitForTask(child, context)).state.outcome).toEqual({
		status: "faulted",
		error: { message: "The call could not resume" },
	});
	expect(app.reviewedTools).toEqual([[]]);
	expect(app.calls).toBe(0);
	expect((await app.root.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is)).toEqual([]);
	expect((await app.runtime.snapshot(LiveDoc, app.root.id, context))?.tools).toBeUndefined();
});

test("an answer from a direct generation task can finish without an associated run", async () => {
	await using app = await fixture();
	app.provider.setResponses([fauxAssistantMessage("Detached answer")]);
	const saved = await app.seed("request");
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("completed");
	await app.runtime.waitForIdle(context);
	expect(app.provider.state.callCount).toBe(1);
	expect(app.reviews).toBe(0);
	expect((await app.runtime.snapshot(LiveDoc, app.root.id, context))?.run).toBeUndefined();
});

test("a detached generation waits for yield reviewers without inventing a live run", async () => {
	await using app = await fixture("review-yield");
	app.provider.setResponses([fauxAssistantMessage("Reviewed detached answer")]);
	const saved = await app.seed("request");
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("completed");
	await app.runtime.waitForIdle(context);
	expect(app.reviews).toBe(1);
	expect(app.provider.state.callCount).toBe(1);
	expect((await app.runtime.snapshot(LiveDoc, app.root.id, context))?.run).toBeUndefined();
	expect(
		(await app.root.entries({}, 100, undefined, context)).items.flatMap((entry) => entry.model ?? []),
	).toContainEqual(
		expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "Reviewed detached answer" }] }),
	);
});

test("a run with no earlier first-entry marker uses its completed answer for after-run review", async () => {
	await using app = await fixture();
	app.provider.setResponses([fauxAssistantMessage("First recorded answer")]);
	const saved = await app.seed("request", true);
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("completed");
	await app.runtime.waitForIdle(context);
	expect(app.reviews).toBe(1);
	expect((await app.runtime.snapshot(LiveDoc, app.root.id, context))?.run).toBeUndefined();
});

test("aborting a saved tools checkpoint whose entry is not an assistant does not invent tool calls", async () => {
	await using app = await fixture();
	const saved = await app.seed("abort-tools");
	await app.runtime.abortTask(saved.task, context);
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("aborted");
	expect(app.calls).toBe(0);
	expect(app.provider.state.callCount).toBe(0);
	expect((await app.root.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is)).toEqual([]);
});

test("a direct generation can accept one continuation without creating a run owner", async () => {
	await using app = await fixture("continue");
	app.provider.setResponses([fauxAssistantMessage("Initial answer"), fauxAssistantMessage("Final answer")]);
	const saved = await app.seed("request");
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("completed");
	await app.runtime.waitForIdle(context);
	expect(app.provider.state.callCount).toBe(2);
	expect(
		(await app.root.entries({}, 100, undefined, context)).items.flatMap((entry) => entry.model ?? []),
	).toContainEqual(expect.objectContaining({ role: "user", content: "Further work" }));
	expect((await app.runtime.snapshot(LiveDoc, app.root.id, context))?.run).toBeUndefined();
});

test("a terminating queued tool can finish when the saved run owner is absent", async () => {
	await using app = await fixture("terminate");
	const saved = await app.seed("tools");
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome).toEqual({
		status: "completed",
		result: { entryId: saved.answer },
	});
	await app.runtime.waitForIdle(context);
	expect(app.calls).toBe(1);
	expect(app.provider.state.callCount).toBe(0);
	expect(app.reviewedTools).toHaveLength(1);
	expect(app.reviewedTools[0]).toHaveLength(1);
	expect((await app.runtime.snapshot(LiveDoc, app.root.id, context))?.run).toBeUndefined();
});

test("a direct request with no advertised tools refuses a provider tool call before continuing", async () => {
	await using app = await fixture();
	app.provider.setResponses([
		fauxAssistantMessage([fauxToolCall("answer", {}, { id: "unadvertised" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Continue without that tool"),
	]);
	const saved = await app.seed("request");
	app.runtime.resume();
	expect((await app.runtime.waitForTask(saved.task, context)).state.outcome.status).toBe("completed");
	await app.runtime.waitForIdle(context);
	expect(app.calls).toBe(0);
	expect(app.provider.state.callCount).toBe(2);
	const results = (await app.root.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is);
	expect(results).toHaveLength(1);
	expect(results[0]?.model).toContainEqual(expect.objectContaining({ isError: true }));
});
