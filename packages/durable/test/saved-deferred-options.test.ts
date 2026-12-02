import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { AssistantEntry, createRegistry, Runtime, LiveDoc } from "../src/index.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

test.each(["poll", "retry", "interrupted"] as const)(
	"a saved %s request without an optional thinking level uses the default polling delay and finishes once",
	async (phase) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-poll-options-"));
		const open = () => openNodeSqliteStorage(join(directory, "session.sqlite"));
		const models = createModels();
		const provider = fauxProvider({ deferred: { pendingFetches: 1 } });
		models.setProvider(provider.provider);
		provider.setResponses([fauxAssistantMessage("Completed the saved request")]);
		let now = 1000;
		const options = {
			models,
			registry: createRegistry(),
			now: () => now,
			onWake() {},
			settings: {
				stream: { deferred: true },
				compaction: { enabled: false },
				retry: { enabled: true, maxRetries: 2, baseDelayMs: 0 },
			},
		};
		let runtime = await Runtime.open(await open(), options, context);
		try {
			const conversation = await runtime.root(context, {
				agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
			});
			const receipt = await conversation.submit({ type: "input", content: "Save and finish" }, context);
			await vi.waitFor(async () =>
				expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.generation?.deferred).toEqual({
					pollAt: 6000,
				}),
			);
			const taskId = (await runtime.snapshot(LiveDoc, conversation.id, context))!.run!.taskId;
			await runtime.close(context);
			const storage = await open();
			try {
				const task = await storage.task(taskId, context);
				if (task?.state.status !== "sleeping") throw new Error("The saved task is not sleeping");
				const poll = task.state.checkpoint;
				if (poll === null || typeof poll !== "object" || Array.isArray(poll) || poll.phase !== "poll")
					throw new Error("The saved poll checkpoint is missing");
				if (poll.model === undefined || poll.handle === undefined || poll.cutoff === undefined)
					throw new Error("The saved provider request is incomplete");
				const { thinkingLevel: _thinkingLevel, ...withoutThinking } = poll;
				const checkpoint =
					phase === "retry"
						? {
								phase: "retry",
								attempt: 1,
								until: 6000,
								poll: { model: poll.model, handle: poll.handle, cutoff: poll.cutoff },
							}
						: withoutThinking;
				await commitWrites(
					storage,
					[
						{
							type: "task",
							value: {
								...task,
								...(phase === "interrupted" ? { restarts: 0 } : {}),
								state:
									phase === "interrupted"
										? { status: "pending", checkpoint }
										: { status: "sleeping", until: 6000, checkpoint },
							},
						},
					],
					context,
				);
			} finally {
				await storage.close(context);
			}
			now = 6000;
			runtime = await Runtime.open(await open(), options, context);
			runtime.resume();
			await vi.waitFor(async () =>
				expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.generation?.deferred).toEqual({
					pollAt: 11000,
				}),
			);
			expect(provider.state.deferredFetchCount).toBe(1);
			const pending = await runtime.getTask(taskId, context);
			expect(pending?.state).toMatchObject({ status: "sleeping", until: 11000, checkpoint: { phase: "poll" } });
			expect(pending?.state.checkpoint).not.toHaveProperty("thinkingLevel");
			now = 11000;
			runtime.resume();
			const restored = await runtime.submission(receipt.id, context);
			if (!restored) throw new Error("The saved submission is missing");
			expect(await restored.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			expect(provider.state.callCount).toBe(1);
			expect(provider.state.deferredFetchCount).toBe(2);
			const entries = (await runtime.conversation(conversation.id, context))!;
			const answers = (await entries.entries({}, 100, undefined, context)).items.filter(AssistantEntry.is);
			expect(answers).toHaveLength(1);
			expect(answers[0]?.model).toMatchObject([
				{ stopReason: "stop", content: [{ type: "text", text: "Completed the saved request" }] },
			]);
			expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		} finally {
			await runtime.close(context);
			await rm(directory, { recursive: true, force: true });
		}
	},
);
