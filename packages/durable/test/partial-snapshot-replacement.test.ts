import { expect, test } from "vitest";
import { fauxAssistantMessage, fauxText, fauxThinking } from "@ark/ai";
import { track } from "@ark/core/json-changes";
import type { LiveState } from "../src/conversations/live-progress.ts";
import { PartialChanges, type PartialMessage } from "../src/agents/streaming-message-changes.ts";

test.each(["removed", "text", "thinking"] as const)(
	"a partial snapshot whose tracked call was %s never publishes its stale argument changes",
	(replacement) => {
		const template = fauxAssistantMessage([]);
		const partial: PartialMessage = {
			role: template.role,
			api: template.api,
			provider: template.provider,
			model: template.model,
			usage: structuredClone(template.usage),
			stopReason: template.stopReason,
			timestamp: template.timestamp,
			content: [{ type: "toolCall", id: "replaced-call", name: "save", arguments: { next: 1 } }],
		};
		const changes = new PartialChanges();
		changes.observe({ type: "toolcall_start", contentIndex: 0, partial });
		changes.observe({ type: "toolcall_delta", contentIndex: 0, delta: '{"next":1}', partial });
		partial.content =
			replacement === "removed"
				? []
				: replacement === "text"
					? [fauxText("Replacement response")]
					: [fauxThinking("Replacement reasoning")];
		const snapshot = structuredClone(partial);
		const tracker = track<{ generation: NonNullable<LiveState["generation"]> }>({ generation: { attempt: 1 } });
		const batch = changes.take(snapshot);
		const write = tracker.beginChange();
		changes.commit(write.state.generation, snapshot, batch);
		tracker.adopt(write.prepare());
		expect(tracker.value.generation.message).toEqual(snapshot);
		expect(tracker.value.generation.message?.content).toEqual(
			replacement === "removed"
				? []
				: replacement === "text"
					? [{ type: "text", text: "Replacement response" }]
					: [{ type: "thinking", thinking: "Replacement reasoning" }],
		);
		expect(structuredClone(partial)).toEqual(snapshot);
	},
);
