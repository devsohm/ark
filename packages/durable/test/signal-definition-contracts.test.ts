import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { Type } from "typebox";
import { expect, test } from "vitest";
import { createSession, defineSignal, defineTask, MemoryStorage, type SignalToken } from "../src/index.ts";

test.each(["bigint", "bytes", "undefined"])("signal schemas reject a non-JSON %s inside a type array", (type) => {
	expect(() =>
		defineSignal({ name: "json-only", version: 1, schema: Type.Unsafe({ type: ["string", type] }) }),
	).toThrow(`schema admits non-JSON values (${type})`);
});

test("a structural imitation of a signal token cannot deliver a value", async () => {
	const valid = defineSignal({ name: "registered-reply", version: 1, schema: Type.String() });
	const imitation: SignalToken<string> = { name: valid.name, version: 1, key: (key) => ({ signal: valid.name, key }) };
	const task = defineTask<null, { phase: "hold" }, null>({
		name: "signal-definition-job",
		version: 1,
		initial: () => ({ phase: "hold" }),
		phases: {
			async hold() {
				throw new Error("The paused task must not execute");
			},
		},
		async abort() {},
	});
	const session = createSession(new MemoryStorage());
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const id = await session.commit(
			(tx) => tx.createTask(task, null, { conversationId: conversation.id, ownership: { kind: "conversation" } }),
			context,
		);
		await expect(session.commit((tx) => tx.signal(id, imitation, "answer", "forged"), context)).rejects.toThrow(
			"was not built by defineSignal()",
		);
		expect(await session.commit((tx) => tx.signal(id, valid, "answer", "accepted"), context)).toBe("delivered");
		expect(await session.commit((tx) => tx.signal(id, valid, "answer", "duplicate"), context)).toBe("duplicate");
	} finally {
		await session.close(context);
	}
});
