import { fauxAssistantMessage, fauxText, fauxToolCall, ToolCallArgumentsStream } from "@ark/ai";
import { track } from "@ark/core/json-changes";
import { expect, test } from "vitest";
import type { LiveState } from "../src/conversations/live-progress.ts";
import { PartialChanges, type PartialMessage } from "../src/agents/streaming-message-changes.ts";

test("a rejected partial publication retains argument changes and survives a later live-message reset", () => {
	const partial = fauxAssistantMessage([fauxText(""), fauxToolCall("save", {}, { id: "saved-call" })]);
	const argumentParser = new ToolCallArgumentsStream();
	const changes = new PartialChanges();
	const tracker = track<{ generation: NonNullable<LiveState["generation"]> }>({ generation: { attempt: 1 } });
	changes.observe({ type: "toolcall_start", contentIndex: 1, partial });
	const append = (text: string, argumentsText: string) => {
		const textBlock = partial.content[0];
		const call = partial.content[1];
		if (textBlock?.type !== "text" || call?.type !== "toolCall") throw new Error("Invalid fixture");
		textBlock.text += text;
		call.arguments = argumentParser.append(argumentsText);
		changes.observe({ type: "text_delta", contentIndex: 0, delta: text, partial });
		changes.observe({ type: "toolcall_delta", contentIndex: 1, delta: argumentsText, partial });
	};
	const publish = (rejected = false) => {
		const copy: PartialMessage = JSON.parse(JSON.stringify(partial));
		const batch = changes.take(copy);
		const change = tracker.beginChange();
		changes.commit(change.state.generation, copy, batch);
		if (rejected) {
			change.abort();
			changes.restore(batch);
		} else tracker.adopt(change.prepare());
	};
	append("Preparing", '{"rows":["first');
	publish(true);
	expect(tracker.value.generation.message).toBeUndefined();
	append(" file", ' row"],"enabled":t');
	publish();
	expect(tracker.value.generation.message?.content[0]).toEqual({ type: "text", text: "Preparing file" });
	const reset = tracker.beginChange();
	delete reset.state.generation.message;
	tracker.adopt(reset.prepare());
	append(" now", "rue}");
	publish();
	expect(tracker.value.generation.message?.content).toMatchObject([
		{ type: "text", text: "Preparing file now" },
		{ type: "toolCall", arguments: { rows: ["first row"], enabled: true } },
	]);
	const call = partial.content[1];
	if (call?.type !== "toolCall") throw new Error("Invalid fixture");
	changes.observe({ type: "toolcall_end", contentIndex: 1, toolCall: call, partial });
	changes.observe({ type: "text_end", contentIndex: 0, content: "Final", partial });
	partial.content[0] = { type: "text", text: "Final" };
	publish();
	expect(tracker.value.generation.message?.content[0]).toEqual({ type: "text", text: "Final" });
});
