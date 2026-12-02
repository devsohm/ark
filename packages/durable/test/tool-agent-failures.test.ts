import { fauxAssistantMessage, fauxToolCall, Type } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { afterEach, expect, test, vi } from "vitest";
import {
	AssistantEntry,
	defineTool,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
	type TaskId,
} from "../src/index.ts";
import { agent, closeSchedulers, open, root } from "./scheduler-support.ts";

afterEach(closeSchedulers);

test("shutdown during cancellation error reporting preserves its cause and the recoverable abort checkpoint", async () => {
	const entered = Promise.withResolvers<void>(),
		interrupted = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	const cancelFailure = new Error("The external cancellation failed during shutdown");
	let cancellations = 0,
		closing: Promise<void> | undefined;
	class Storage extends MemoryStorage {
		watched: TaskId | undefined;
		taskAtClose: Awaited<ReturnType<MemoryStorage["task"]>>;
		entriesAtClose: Awaited<ReturnType<MemoryStorage["scanEntries"]>> | undefined;
		override async close(call: Parameters<MemoryStorage["close"]>[0]) {
			if (this.watched !== undefined) this.taskAtClose = await this.task(this.watched, call);
			if (this.taskAtClose !== undefined)
				this.entriesAtClose = await this.scanEntries(
					{ conversationId: this.taskAtClose.conversationId },
					10,
					undefined,
					call,
				);
			await super.close(call);
		}
	}
	const storage = new Storage();
	const tool = defineTool({
		name: "cancel-and-close",
		description: "Keep an external ticket while cancellation completes",
		parameters: Type.Object({}),
		async execute(_args, _api, call) {
			const signal = call.abortSignal;
			if (!signal) throw new Error("Expected a cancellable tool context");
			signal.addEventListener("abort", () => interrupted.resolve(), { once: true });
			entered.resolve();
			await release.promise;
			return { kind: "sleep", until: Date.now() + 60000, checkpoint: { ticket: "saved" } };
		},
		async cancel() {
			cancellations++;
			// Let error reporting enter its metadata wait before shutdown cancels that wait.
			queueMicrotask(() =>
				queueMicrotask(() => {
					closing = opened.session.close(context);
					closing.catch(() => {});
				}),
			);
			throw cancelFailure;
		},
	});
	const opened = await open([ToolTask], {
		storage,
		agent: async () => ({ ...agent, tools: [tool], callable: [tool] }),
	});
	const conversation = await root(opened.session);
	const taskId = await opened.session.commit(async (tx) => {
		const assistant = await tx.appendEntry(AssistantEntry, conversation, {
			model: [fauxAssistantMessage([fauxToolCall(tool.name, {}, { id: "closing-call" })], { stopReason: "toolUse" })],
		});
		const id = await tx.createTask(
			ToolTask,
			{ kind: "model", assistant: assistant.id, callId: "closing-call" },
			{
				ownership: { kind: "conversation" },
				conversationId: conversation,
			},
		);
		(await tx.doc(LiveDoc, conversation)).tools = [
			{ callId: "closing-call", name: tool.name, taskId: id, status: "pending" },
		];
		return id;
	}, context);
	storage.watched = taskId;
	let aborting: ReturnType<typeof opened.scheduler.abort> | undefined;
	try {
		opened.scheduler.resume();
		await entered.promise;
		aborting = opened.scheduler.abort(taskId, context);
		aborting.catch(() => {});
		await interrupted.promise;
		release.resolve();
		expect(await opened.session.closed).toEqual({ kind: "closed" });
		expect(await aborting).toBe("marked");
		expect(cancellations).toBe(1);
		expect(storage.taskAtClose).toMatchObject({
			id: taskId,
			abortRequested: true,
			state: { status: "pending", checkpoint: { phase: "execute", arguments: {}, replay: "unsafe" } },
		});
		expect(storage.entriesAtClose?.items.filter(ToolResultEntry.is)).toEqual([]);
		expect(opened.reports).toEqual([
			{
				error: cancelFailure,
				info: {
					kind: "extension_error",
					task: { id: taskId, kind: ToolTask.definition.name, conversationId: conversation },
				},
			},
		]);
	} finally {
		release.resolve();
		await Promise.allSettled([opened.session.close(context), closing, aborting]);
	}
});

test.each(["call", "parked"] as const)("a failed agent resolver faults the tool's %s phase once", async (phase) => {
	let unavailable = phase === "call";
	let executions = 0;
	let cancellations = 0;
	const failure = new Error("The agent configuration is unavailable");
	const tool = defineTool({
		name: "externalJob",
		description: "Wait for an external result",
		parameters: Type.Object({}),
		async execute() {
			executions++;
			return { kind: "sleep", until: Date.now() + 60000, checkpoint: { ticket: "retained" } };
		},
		async cancel() {
			cancellations++;
		},
	});
	const opened = await open([ToolTask], {
		agent: async () => {
			if (unavailable) throw failure;
			return { ...agent, tools: [tool], callable: [tool] };
		},
	});
	const conversation = await root(opened.session);
	const taskId = await opened.session.commit(async (tx) => {
		const assistant = await tx.appendEntry(AssistantEntry, conversation, {
			model: [fauxAssistantMessage([fauxToolCall(tool.name, {}, { id: "external-call" })], { stopReason: "toolUse" })],
		});
		const id = await tx.createTask(
			ToolTask,
			{ kind: "model", assistant: assistant.id, callId: "external-call" },
			{ ownership: { kind: "conversation" }, conversationId: conversation },
		);
		(await tx.doc(LiveDoc, conversation)).tools = [
			{ callId: "external-call", name: tool.name, taskId: id, status: "pending" },
		];
		return id;
	}, context);
	opened.scheduler.resume();
	if (phase === "parked") {
		await vi.waitFor(async () => expect((await opened.storage.task(taskId, context))?.state.status).toBe("sleeping"));
		unavailable = true;
		await opened.scheduler.abort(taskId, context);
	}
	const task = await opened.scheduler.waitForTask(taskId, context);
	expect(task.state).toMatchObject({
		status: "terminal",
		outcome: { status: "faulted", error: { message: failure.message } },
	});
	expect(executions).toBe(phase === "call" ? 0 : 1);
	expect(cancellations).toBe(0);
	const results = await opened.storage.scanEntries({ conversationId: conversation }, 10, undefined, context);
	expect(results.items.filter(ToolResultEntry.is)).toEqual([]);
	await vi.waitFor(() => expect(opened.reports.filter(({ info }) => info.kind === "task_faulted")).toHaveLength(1));
	if (phase === "parked")
		expect(opened.reports.map(({ error }) => String(error))).toContain(
			`Error: Tool ${tool.name} is not available: its parked call external-call was not cancelled`,
		);
});

test.each(["cancel", "structured-result"] as const)(
	"an admitted %s tool retains its outcome when later agent resolution fails",
	async (phase) => {
		let unavailable = false,
			executions = 0,
			cancellations = 0;
		const resolverFailure = new Error("Agent metadata disappeared"),
			cancelFailure = new Error("The external cancellation failed");
		const tool = defineTool({
			name: "changing-metadata",
			description: "Finish work while its agent metadata changes",
			parameters: Type.Object({}),
			structuredOutputSchema: Type.Object({ count: Type.Number() }),
			async execute() {
				executions++;
				if (phase === "cancel") return { kind: "sleep", until: Date.now() + 60000, checkpoint: { ticket: "saved" } };
				unavailable = true;
				return { output: [{ type: "text", text: "kept output" }], structuredOutput: { count: "invalid" } };
			},
			async cancel() {
				cancellations++;
				unavailable = true;
				throw cancelFailure;
			},
		});
		const opened = await open([ToolTask], {
			agent: async () => {
				if (unavailable) throw resolverFailure;
				return { ...agent, tools: [tool], callable: [tool] };
			},
		});
		const conversation = await root(opened.session);
		const taskId = await opened.session.commit(async (tx) => {
			const assistant = await tx.appendEntry(AssistantEntry, conversation, {
				model: [
					fauxAssistantMessage([fauxToolCall(tool.name, {}, { id: "metadata-call" })], { stopReason: "toolUse" }),
				],
			});
			const id = await tx.createTask(
				ToolTask,
				{ kind: "model", assistant: assistant.id, callId: "metadata-call" },
				{ ownership: { kind: "conversation" }, conversationId: conversation },
			);
			(await tx.doc(LiveDoc, conversation)).tools = [
				{ callId: "metadata-call", name: tool.name, taskId: id, status: "pending" },
			];
			return id;
		}, context);
		opened.scheduler.resume();
		if (phase === "cancel") {
			await vi.waitFor(async () => expect((await opened.storage.task(taskId, context))?.state.status).toBe("sleeping"));
			await opened.scheduler.abort(taskId, context);
		}
		const task = await opened.scheduler.waitForTask(taskId, context);
		expect(task.state).toMatchObject({
			status: "terminal",
			outcome: { status: phase === "cancel" ? "aborted" : "completed" },
		});
		expect({ executions, cancellations }).toEqual({ executions: 1, cancellations: phase === "cancel" ? 1 : 0 });
		expect(opened.reports).toHaveLength(1);
		expect(opened.reports[0]?.info).toEqual({
			kind: "extension_error",
			task: { id: taskId, kind: ToolTask.definition.name, conversationId: conversation },
		});
		if (phase === "cancel") expect(opened.reports[0]?.error).toBe(cancelFailure);
		else expect(String(opened.reports[0]?.error)).toContain("structuredOutput");
		const results = (
			await opened.storage.scanEntries({ conversationId: conversation }, 10, undefined, context)
		).items.filter(ToolResultEntry.is);
		expect(results).toHaveLength(1);
		expect(results[0]?.model?.[0]).toMatchObject({ role: "toolResult", isError: phase === "cancel" });
		if (phase === "structured-result")
			expect(results[0]?.model?.[0]?.content).toEqual([{ type: "text", text: "kept output" }]);
		const later = await opened.session.commit(async (tx) => {
			const assistant = await tx.appendEntry(AssistantEntry, conversation, {
				model: [fauxAssistantMessage([fauxToolCall(tool.name, {}, { id: "later-call" })], { stopReason: "toolUse" })],
			});
			return tx.createTask(
				ToolTask,
				{ kind: "model", assistant: assistant.id, callId: "later-call" },
				{ ownership: { kind: "conversation" }, conversationId: conversation },
			);
		}, context);
		expect((await opened.scheduler.waitForTask(later, context)).state.outcome).toMatchObject({
			status: "faulted",
			error: { message: resolverFailure.message },
		});
		expect(executions).toBe(1);
	},
);
