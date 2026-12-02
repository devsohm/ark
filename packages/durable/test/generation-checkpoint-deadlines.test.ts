import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { isJsonValue } from "@ark/core/json";
import { expect, test } from "vitest";
import {
	AgentDoc,
	AssistantEntry,
	createRegistry,
	createSession,
	GenerationTask,
	Runtime,
	LiveDoc,
	UserEntry,
	type GenerationCheckpoint,
	type EntryId,
	type Report,
} from "../src/index.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

type Phase = "prepare" | "request" | "retry" | "poll" | "tools" | "afterTools";

async function fixture(phase: Phase, restarts: number) {
	const directory = await mkdtemp(join(tmpdir(), "ark-checkpoint-deadline-"));
	const open = () => openNodeSqliteStorage(join(directory, "session.sqlite"));
	const provider = fauxProvider();
	const models = createModels();
	models.setProvider(provider.provider);
	const model = { provider: provider.provider.id, modelId: provider.getModel().id };
	const handle = { ...model, api: provider.getModel().api, id: "saved-provider-job" };
	const reports: Report[] = [];
	let runtime: Runtime | undefined;
	try {
		const session = createSession(await open());
		const saved = await (async () => {
			try {
				return await session.commit(async (tx) => {
					const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
					(await tx.doc(AgentDoc, conversation.id)).model = model;
					const input = await tx.appendEntry(UserEntry, conversation.id, {
						model: [{ role: "user", content: "Complete the saved work", timestamp: 0 }],
					});
					const answer = await tx.appendEntry(AssistantEntry, conversation.id, {
						model: [fauxAssistantMessage("Earlier saved answer")],
					});
					const task = await tx.createTask(
						GenerationTask,
						{},
						{
							conversationId: conversation.id,
							ownership: { kind: "conversation" },
						},
					);
					(await tx.doc(LiveDoc, conversation.id)).run = { taskId: task, inputs: [], turns: 1, first: input.id };
					return { conversation: conversation.id, task, input: input.id, answer: answer.id };
				}, context);
			} finally {
				await session.close(context);
			}
		})();
		const checkpoint = (input: EntryId, answer: EntryId): GenerationCheckpoint => {
			switch (phase) {
				case "prepare":
					return { phase, attempt: 1 };
				case "request":
					return { phase, attempt: 1, model, thinkingLevel: "off", streamOptions: {}, cutoff: input };
				case "retry":
					return { phase, attempt: 1, until: 60000 };
				case "poll":
					return { phase, attempt: 1, model, cutoff: input, handle, pollAt: 60000 };
				case "tools":
					return { phase, assistant: answer, tools: [], pending: [] };
				case "afterTools":
					return { phase, assistant: answer, tools: [], tasks: [] };
			}
		};
		const storage = await open();
		try {
			const record = await storage.task(saved.task, context);
			if (!record) throw new Error("The saved generation task is missing");
			const value: unknown = JSON.parse(JSON.stringify(checkpoint(saved.input, saved.answer)));
			if (!isJsonValue(value)) throw new Error("The checkpoint is not JSON");
			await commitWrites(
				storage,
				[
					{
						type: "task",
						value: {
							...record,
							...(restarts === 0 ? {} : { restarts }),
							state: { status: "pending", checkpoint: value },
						},
					},
				],
				context,
			);
		} finally {
			await storage.close(context);
		}
		runtime = await Runtime.open(
			await open(),
			{
				models,
				registry: createRegistry(),
				settings: { restartLimit: 2, compaction: { enabled: false } },
				now: () => 1000,
				onReport: (report) => reports.push(report),
			},
			context,
		);
		runtime.resume();
		return {
			runtime,
			saved,
			provider,
			reports,
			handle,
			async [Symbol.asyncDispose]() {
				await runtime?.close(context);
				await rm(directory, { recursive: true, force: true });
			},
		};
	} catch (error) {
		await runtime?.close(context);
		await rm(directory, { recursive: true, force: true });
		throw error;
	}
}

test.each(["prepare", "request", "retry", "poll", "tools", "afterTools"] as const)(
	"a recovered %s checkpoint over its restart limit stops without replaying model work",
	async (phase) => {
		await using app = await fixture(phase, 3);
		const settled = await app.runtime.waitForTask(app.saved.task, context);
		await app.runtime.waitForIdle(context);
		expect(settled.state.outcome).toMatchObject({ status: "failed", error: { detail: { reason: "restart_limit" } } });
		const live = await app.runtime.snapshot(LiveDoc, app.saved.conversation, context);
		expect(live).not.toHaveProperty("run");
		expect(live?.runFailure).toMatchObject({ taskId: app.saved.task, reason: "restart_limit" });
		expect(app.provider.state.callCount).toBe(0);
		expect(app.provider.state.deferredFetchCount).toBe(0);
		expect(app.provider.state.cancelledDeferred).toEqual([]);
		expect(app.reports).toContainEqual(expect.objectContaining({ kind: "task_interrupted", reason: "restart_limit" }));
	},
);

test.each(["retry", "poll"] as const)(
	"a recovered %s checkpoint with a future deadline sleeps before doing provider work",
	async (phase) => {
		await using app = await fixture(phase, 0);
		await expect
			.poll(() => app.runtime.getTask(app.saved.task, context))
			.toMatchObject({
				state: { status: "sleeping", until: 60000, checkpoint: { phase } },
			});
		expect(app.provider.state.callCount).toBe(0);
		expect(app.provider.state.deferredFetchCount).toBe(0);
		await app.runtime.abortTask(app.saved.task, context);
		expect((await app.runtime.waitForTask(app.saved.task, context)).state.outcome).toMatchObject({ status: "aborted" });
		expect(app.provider.state.cancelledDeferred).toEqual(phase === "poll" ? [app.handle] : []);
	},
);
