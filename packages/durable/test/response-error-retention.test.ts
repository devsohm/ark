import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { AssistantMessageEventStream } from "@ark/ai/utils/event-stream";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { AssistantEntry, createRegistry, Runtime, LiveDoc, MemoryStorage, UsageDoc, UserEntry } from "../src/index.ts";

class DelayedUsageStorage extends MemoryStorage {
	readonly entered = Promise.withResolvers<void>();
	readonly release = Promise.withResolvers<void>();
	armed = false;
	#paused = false;
	override async findDocument(...args: Parameters<MemoryStorage["findDocument"]>) {
		if (this.armed && !this.#paused && args[0].kind === UsageDoc.definition.kind) {
			this.#paused = true;
			this.entered.resolve();
			await this.release.promise;
		}
		return super.findDocument(...args);
	}
}

test.each(["generation-retry", "compaction-retry", "overflow", "overflow-usage"] as const)(
	"removing retained provider error text across policy and storage reads preserves the %s decision",
	async (mode) => {
		const models = createModels(),
			provider = fauxProvider(),
			storage = new DelayedUsageStorage(),
			releaseSummary = Promise.withResolvers<void>();
		const overflow = mode.startsWith("overflow");
		const error = fauxAssistantMessage([], {
			stopReason: "error",
			errorMessage: overflow ? "maximum context length exceeded" : "Service overloaded, try again",
		});
		let calls = 0,
			now = 0;
		models.setProvider({
			...provider.provider,
			streamSimple(model, transcript, options) {
				if (++calls !== 1) return provider.provider.streamSimple(model, transcript, options);
				storage.armed = true;
				const stream = new AssistantMessageEventStream();
				stream.push({ type: "error", reason: "error", error });
				stream.end(error);
				return stream;
			},
		});
		provider.setResponses([
			async () => {
				if (overflow) await releaseSummary.promise;
				return fauxAssistantMessage("The previous work and its constraints remain available.");
			},
			fauxAssistantMessage("Recovered answer"),
		]);
		const runtime = await Runtime.open(
			storage,
			{
				models,
				registry: createRegistry(),
				now: () => now,
				onWake() {},
				settings: {
					documentRetentionMs: 0,
					retry: { enabled: true, maxRetries: 1, baseDelayMs: 60000 },
					compaction: {
						enabled: overflow,
						reserveTokens: 1000,
						keepRecentTokens: 100,
						backgroundTokens: 0,
						modelOverrides: {
							"faux/faux-1": {
								get reserveTokens() {
									if (mode === "overflow" && calls === 1) delete error.errorMessage;
									return 1000;
								},
							},
						},
					},
				},
			},
			context,
		);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			await conversation.commit(async (tx) => {
				await tx.appendEntry(UserEntry, conversation.id, {
					model: [{ role: "user", content: "history ".repeat(400), timestamp: 0 }],
				});
				await tx.appendEntry(AssistantEntry, conversation.id, {
					model: [fauxAssistantMessage("earlier answer ".repeat(400))],
				});
				await tx.appendEntry(UserEntry, conversation.id, {
					model: [{ role: "user", content: "Continue the saved task", timestamp: 0 }],
				});
			}, context);
			const submission =
				mode === "compaction-retry"
					? undefined
					: await conversation.submit({ type: "input", content: "Finish the task" }, context);
			const compaction = mode === "compaction-retry" ? await conversation.compact(undefined, context) : undefined;
			await storage.entered.promise;
			delete error.errorMessage;
			storage.release.resolve();
			if (overflow) {
				await expect
					.poll(async () => {
						const taskId = (await runtime.snapshot(LiveDoc, conversation.id, context))?.run?.taskId;
						return taskId === undefined ? undefined : (await runtime.getTask(taskId, context))?.state.checkpoint;
					})
					.toMatchObject({
						phase: "prepare",
						overflow: mode === "overflow" ? "Context overflow" : "maximum context length exceeded",
					});
				releaseSummary.resolve();
			} else {
				await expect
					.poll(async () => {
						const live = await runtime.snapshot(LiveDoc, conversation.id, context);
						return mode === "compaction-retry" ? live?.compactions?.[0]?.retry : live?.generation?.retry;
					})
					.toEqual({ at: 60000, error: "" });
				now = 60000;
				runtime.resume();
			}
			if (compaction !== undefined)
				expect((await runtime.waitForTask(compaction, context)).state.outcome.status).toBe("completed");
			else {
				if (!submission) throw new Error("The submitted request is missing");
				expect(await submission.wait(context)).toMatchObject({ status: "done" });
			}
			await runtime.waitForIdle(context);
			expect(calls).toBe(overflow ? 3 : 2);
			expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.generation).toBeUndefined();
		} finally {
			storage.release.resolve();
			releaseSummary.resolve();
			await runtime.close(context);
		}
	},
);
