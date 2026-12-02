import { fauxToolCall } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createSession, MemoryStorage } from "../src/index.ts";
import { appendToolResult } from "../src/agents/tool-execution.ts";

test("an empty tool result persists as successful empty content with no diagnostics", async () => {
	const storage = new MemoryStorage(),
		session = createSession(storage);
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const result = await session.commit(
			(tx) =>
				appendToolResult(tx, conversation.id, fauxToolCall("read", {}, { id: "read-call" }), {}, { timestamp: 123 }),
			context,
		);
		const saved = await storage.entry(conversation.id, result.id, context);
		expect(saved?.entry).toMatchObject({
			data: { diagnostics: [] },
			model: [
				{ role: "toolResult", toolCallId: "read-call", toolName: "read", content: [], isError: false, timestamp: 123 },
			],
		});
	} finally {
		await session.close(context);
	}
});
