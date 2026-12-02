import { expect, test } from "vitest";
import { fauxAssistantMessage, fauxText } from "@ark/ai";
import { track } from "@ark/core/json-changes";
import { PartialChanges, type PartialMessage } from "../src/agents/streaming-message-changes.ts";
import type { LiveState } from "../src/conversations/live-progress.ts";

test("a partial snapshot changed between capture and commit never applies arguments to replacement text", () => {
	const template = fauxAssistantMessage([]);
	const partial: PartialMessage = {
		role: template.role,
		api: template.api,
		provider: template.provider,
		model: template.model,
		usage: structuredClone(template.usage),
		stopReason: template.stopReason,
		timestamp: template.timestamp,
		content: [{ type: "toolCall", id: "changing", name: "save", arguments: { value: 1 } }],
	};
	const changes = new PartialChanges();
	changes.observe({ type: "toolcall_start", contentIndex: 0, partial });
	changes.observe({ type: "toolcall_delta", contentIndex: 0, delta: '{"value":1}', partial });
	const batch = changes.take(partial);
	partial.content = [fauxText("Replacement answer")];
	const tracker = track<{ generation: NonNullable<LiveState["generation"]> }>({ generation: { attempt: 1 } }),
		change = tracker.beginChange();
	changes.commit(change.state.generation, partial, batch);
	tracker.adopt(change.prepare());
	expect(tracker.value.generation.message?.content).toEqual([{ type: "text", text: "Replacement answer" }]);
});
