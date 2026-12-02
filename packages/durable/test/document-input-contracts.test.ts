import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createSession, defineDoc, MemoryStorage } from "../src/index.ts";

const Counter = defineDoc({
	kind: "document-input-counter",
	version: 2,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});

test.each([undefined, null, "1", false, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
	"document reads reject invalid owners (%s) without poisoning the session",
	async (owner) => {
		const session = createSession(new MemoryStorage());
		try {
			await expect(Reflect.apply(session.snapshot, session, [Counter, owner, context])).rejects.toThrow(
				"requires a conversation ID",
			);
			await expect(session.commit((tx) => Reflect.apply(tx.doc, tx, [Counter, owner]), context)).rejects.toThrow(
				"requires a conversation ID",
			);
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			await session.commit(async (tx) => {
				(await tx.doc(Counter, conversation.id)).count = 7;
			}, context);
			expect(await session.snapshot(Counter, conversation.id, context)).toEqual({ count: 7 });
		} finally {
			await session.close(context);
		}
	},
);

test("document reads reject version regressions and missing migrations while preserving the stored value", async () => {
	const session = createSession(new MemoryStorage());
	const previous = defineDoc({ ...Counter.definition, version: 1, history: "latest", fork: "initial" });
	const next = defineDoc({ ...Counter.definition, version: 3, history: "latest", fork: "initial" });
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		await session.commit(async (tx) => {
			(await tx.doc(Counter, conversation.id)).count = 8;
		}, context);
		await expect(session.snapshot(previous, conversation.id, context)).rejects.toThrow("has newer version 2 than 1");
		await expect(session.snapshot(next, conversation.id, context)).rejects.toThrow("requires migration from version 2");
		await expect(session.commit((tx) => tx.doc(previous, conversation.id), context)).rejects.toThrow(
			"has newer version 2 than 1",
		);
		await expect(session.commit((tx) => tx.doc(next, conversation.id), context)).rejects.toThrow(
			"requires migration from version 2",
		);
		expect(await session.snapshot(Counter, conversation.id, context)).toEqual({ count: 8 });
	} finally {
		await session.close(context);
	}
});

test("changing document history semantics requires a separate definition", async () => {
	const session = createSession(new MemoryStorage());
	const incompatible = defineDoc({ ...Counter.definition, history: "rewindable", fork: "asOf" });
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		await session.commit(async (tx) => {
			(await tx.doc(Counter, conversation.id)).count = 9;
		}, context);
		await expect(session.snapshot(incompatible, conversation.id, context)).rejects.toThrow(
			"does not match the supplied definition semantics",
		);
		await expect(session.commit((tx) => tx.doc(incompatible, conversation.id), context)).rejects.toThrow(
			"does not match the supplied definition semantics",
		);
		expect(await session.snapshot(Counter, conversation.id, context)).toEqual({ count: 9 });
	} finally {
		await session.close(context);
	}
});
