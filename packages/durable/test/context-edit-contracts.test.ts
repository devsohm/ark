import { fauxAssistantMessage } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { MemoryStorage, type EntryDraft } from "../src/index.ts";
import { advanceRange, readContext, readContextFrom } from "../src/agents/model-context.ts";
import { SessionImpl } from "../src/session/session.ts";

test.each(["appended", "replacement"] as const)(
	"cached and historical contexts retain system-message ordering after a %s instruction",
	async (mode) => {
		const storage = new MemoryStorage(),
			session = new SessionImpl(storage);
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			const append = (draft: EntryDraft) => session.commit((tx) => tx.appendEntry(conversation.id, draft), context);
			const empty = await readContextFrom(session, storage, conversation.id, context, undefined, undefined);
			expect(empty.view.messages).toEqual([]);
			const question = { role: "user", content: "Inspect the files", timestamp: 1 } as const;
			const answer = fauxAssistantMessage("Files inspected");
			const instruction = { role: "system", content: "Keep the recorded order.", timestamp: 2 } as const;
			const first = await append({ kind: "question", model: [question] });
			const second = await append({ kind: "answer", model: [answer] });
			await append(
				mode === "appended"
					? { kind: "instructions", model: [instruction] }
					: { kind: "instructions", edits: [{ target: second.id, action: "replace", messages: [instruction] }] },
			);
			const current = await readContextFrom(session, storage, conversation.id, context, undefined, empty.range);
			expect(current.view.messages).toEqual(
				mode === "appended" ? [question, answer, instruction] : [instruction, question],
			);
			const historical = await readContextFrom(session, storage, conversation.id, context, second.id, current.range);
			expect(historical.view.messages).toEqual([question, answer]);
			expect(
				(await readContextFrom(session, storage, conversation.id, context, second.id, historical.range)).view.messages,
			).toEqual([question, answer]);
			const edit = await append({ kind: "omit", edits: [{ target: first.id, action: "omit" }] });
			if (!current.range) throw new Error("The current transcript has no range");
			const advanced = advanceRange(current.range, [edit]);
			expect(advanced?.view.messages).toEqual(mode === "appended" ? [answer, instruction] : [instruction]);
			expect(await readContext(session, storage, conversation.id, context)).toEqual(advanced?.view);
			expect((await storage.entry(conversation.id, second.id, context))?.entry.model).toEqual([answer]);
		} finally {
			await session.close(context);
		}
	},
);

test("moving a context head before a cached range reloads the retained history and refuses foreign entry positions", async () => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	try {
		const { conversation, other } = await session.commit(
			async (tx) => ({
				conversation: await tx.createConversation({ ownership: { kind: "ownerless" } }),
				other: await tx.createConversation({ ownership: { kind: "ownerless" } }),
			}),
			context,
		);
		const first = await session.commit(
			(tx) =>
				tx.appendEntry(conversation.id, {
					kind: "message",
					model: [{ role: "user", content: "Before reset", timestamp: 1 }],
				}),
			context,
		);
		await session.commit(
			(tx) =>
				tx.appendEntry(conversation.id, {
					kind: "reset",
					head: "self",
					model: [{ role: "user", content: "Reset", timestamp: 2 }],
				}),
			context,
		);
		const cached = await readContextFrom(session, storage, conversation.id, context, undefined, undefined);
		expect(cached.view.messages).toEqual([{ role: "user", content: "Reset", timestamp: 2 }]);
		const backward = await session.commit(
			(tx) =>
				tx.appendEntry(conversation.id, {
					kind: "summary",
					head: first.id,
					model: [{ role: "user", content: "Earlier history retained", timestamp: 3 }],
				}),
			context,
		);
		if (!cached.range) throw new Error("Missing range after reset");
		expect(advanceRange(cached.range, [backward])).toBeUndefined();
		const fresh = await readContextFrom(session, storage, conversation.id, context, undefined, cached.range);
		expect(fresh.view.messages).toEqual([
			{ role: "user", content: "Earlier history retained", timestamp: 3 },
			{ role: "user", content: "Before reset", timestamp: 1 },
		]);
		const foreign = await session.commit((tx) => tx.appendEntry(other.id, { kind: "foreign" }), context);
		await expect(readContextFrom(session, storage, conversation.id, context, foreign.id, fresh.range)).rejects.toThrow(
			"not visible from conversation",
		);
	} finally {
		await session.close(context);
	}
});
