import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type Message } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { Runtime, MemoryStorage, createRegistry, CompactionEntry } from "../src/index.ts";
import { selectCut, serializeConversation } from "../src/agents/compaction.ts";

test.each(["successive-users", "combined-user-and-answer", "no-user-boundary"] as const)(
	"compaction respects %s history boundaries",
	async (mode) => {
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry: createRegistry() },
			context,
		);
		try {
			const conversation = await runtime.root(context);
			const model: Message[][] =
				mode === "successive-users"
					? [
							[{ role: "user", content: "older question", timestamp: 1 }],
							[{ role: "user", content: "follow-up question", timestamp: 2 }],
							[fauxAssistantMessage("the answer")],
						]
					: mode === "combined-user-and-answer"
						? [
								[{ role: "user", content: "older question", timestamp: 1 }],
								[fauxAssistantMessage([fauxToolCall("read", {}, { id: "unanswered" })], { stopReason: "toolUse" })],
								[{ role: "user", content: "follow-up question", timestamp: 2 }, fauxAssistantMessage("the answer")],
							]
						: [[{ role: "system", content: "Retain these instructions", timestamp: 1 }]];
			await conversation.commit(async (tx) => {
				for (const contribution of model)
					await tx.appendEntry(conversation.id, { kind: "history", model: contribution });
			}, context);
			const view = await conversation.context(context);
			expect(view.contributions).toEqual(model);
			expect(selectCut(view, 1)).toBe(mode === "no-user-boundary" ? undefined : 2);
			expect((await conversation.context(context)).contributions).toEqual(model);
		} finally {
			await runtime.close(context);
		}
	},
);

test("summary serialization keeps a reasoning-only response out of the handover text", () => {
	expect(serializeConversation([fauxAssistantMessage([{ type: "thinking", thinking: "private reasoning" }])])).toBe("");
});

test.each([0, -1])(
	"an uncapped model with maxTokens=%s still honors the configured summary budget",
	async (maxTokens) => {
		const models = createModels(),
			provider = fauxProvider({ models: [{ id: "summary", reasoning: true, maxTokens }] });
		let request: { reasoning?: string; maxTokens?: number } | undefined;
		models.setProvider({
			...provider.provider,
			streamSimple(model, transcript, options) {
				request = options;
				return provider.provider.streamSimple(model, transcript, options);
			},
		});
		provider.setResponses([
			fauxAssistantMessage([
				{ type: "thinking", thinking: "plan" },
				{ type: "text", text: "Saved work" },
			]),
		]);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{
				models,
				registry: createRegistry(),
				settings: { compaction: { enabled: false, reserveTokens: 100, keepRecentTokens: 1, backgroundTokens: 0 } },
			},
			context,
		);
		try {
			const conversation = await runtime.root(context, {
				agent: { model: { provider: "faux", modelId: "summary" }, thinkingLevel: "low" },
			});
			await conversation.commit(async (tx) => {
				await tx.appendEntry(conversation.id, {
					kind: "history",
					model: [{ role: "user", content: "old history ".repeat(40), timestamp: 1 }],
				});
				await tx.appendEntry(conversation.id, { kind: "history", model: [fauxAssistantMessage("recent answer")] });
			}, context);
			const task = await runtime.waitForTask(await conversation.compact(undefined, context), context);
			expect(task.state.outcome.status).toBe("completed");
			expect(request).toMatchObject({ reasoning: "low", maxTokens: 80 });
			const entries = (await conversation.entries({}, 100, undefined, context)).items.filter(CompactionEntry.is);
			expect(entries).toHaveLength(1);
			expect(JSON.stringify(entries)).toContain("Saved work");
			expect(JSON.stringify(entries)).not.toContain("plan");
		} finally {
			await runtime.close(context);
		}
	},
);
