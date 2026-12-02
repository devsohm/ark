import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	GenerationTask,
	Runtime,
	MemoryStorage,
	UserEntry,
	type GenerationCheckpoint,
} from "../src/index.ts";
import { createCompaction } from "../src/agents/compaction.ts";

test.each(["deferred", "retry"] as const)(
	"a %s response retains a completed compaction marker across its next checkpoint",
	async (mode) => {
		const models = createModels(),
			provider = fauxProvider({ deferred: { pendingFetches: 1, pollAfterMs: 0 } }),
			registry = createRegistry();
		models.setProvider(provider.provider);
		provider.setResponses(
			mode === "retry"
				? [
						fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 temporary server error" }),
						fauxAssistantMessage("Recovered"),
					]
				: [fauxAssistantMessage("Recovered")],
		);
		const model = { provider: provider.provider.id, modelId: provider.getModel().id };
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{
				models,
				registry,
				settings: {
					compaction: { enabled: false },
					stream: { deferred: mode === "deferred" },
					retry: { enabled: true, maxRetries: 1, baseDelayMs: 0 },
				},
			},
			context,
		);
		try {
			const conversation = await runtime.root(context, { agent: { model } });
			const { task, compacted } = await conversation.commit(async (tx) => {
				await tx.appendEntry(UserEntry, conversation.id, {
					model: [{ role: "user", content: "Continue after compaction", timestamp: 0 }],
				});
				const compacted = await createCompaction(tx, conversation.id, { reason: "manual" });
				const checkpoint: GenerationCheckpoint = { phase: "prepare", attempt: 1, compacted };
				const task = await tx.createTask(
					{ definition: { ...GenerationTask.definition, initial: () => checkpoint } },
					{},
					{ ownership: { kind: "conversation" } },
				);
				return { task, compacted };
			}, context);
			const seen: unknown[] = [];
			const observation = runtime.observeCommits({
				advance(commit) {
					for (const change of commit.changes)
						if (change.type === "task" && change.value.id === task) seen.push(change.value.state.checkpoint);
				},
				end() {},
			});
			try {
				runtime.resume();
				expect((await runtime.waitForTask(task, context)).state.outcome.status).toBe("completed");
				await runtime.waitForIdle(context);
				expect(seen).toContainEqual(expect.objectContaining({ phase: mode === "retry" ? "retry" : "poll", compacted }));
				const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
				expect(entries.filter(AssistantEntry.is).flatMap((entry) => entry.model ?? [])).toContainEqual(
					expect.objectContaining({ content: [{ type: "text", text: "Recovered" }] }),
				);
				expect(provider.state.callCount).toBe(mode === "retry" ? 2 : 1);
			} finally {
				observation.detach();
			}
		} finally {
			await runtime.close(context);
		}
	},
);
