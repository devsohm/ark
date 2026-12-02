import { fauxAssistantMessage, type AssistantMessage } from "@ark/ai";
import { track } from "@ark/core/json-changes";
import { expect, test } from "vitest";
import type { LiveState } from "../src/conversations/live-progress.ts";
import { PartialChanges, type PartialMessage } from "../src/agents/streaming-message-changes.ts";

test.each([false, true])(
	"a tool ending during a pending partial publication keeps its final arguments, earlier write rejected=%s",
	(rejected) => {
		const base = fauxAssistantMessage([]),
			arguments_: Record<string, number> = { prior: 0 };
		const partial = {
			role: base.role,
			api: base.api,
			provider: base.provider,
			model: base.model,
			usage: structuredClone(base.usage),
			stopReason: base.stopReason,
			timestamp: base.timestamp,
			content: [{ type: "toolCall", id: "finishing-call", name: "save", arguments: arguments_ }],
		} satisfies AssistantMessage;
		const initial: PartialMessage = structuredClone(partial);
		const tracker = track<{ generation: NonNullable<LiveState["generation"]> }>({
			generation: { attempt: 1, message: initial },
		});
		const changes = new PartialChanges();
		changes.observe({ type: "toolcall_start", contentIndex: 0, partial });
		const call = partial.content[0];
		if (call?.type !== "toolCall") throw new Error("The fixture has no tool call");
		call.arguments = { next: 1 };
		changes.observe({ type: "toolcall_delta", contentIndex: 0, delta: '{"next":1}', partial });
		const copy: PartialMessage = structuredClone(partial);
		const batch = changes.take(copy);
		if (rejected) {
			const change = tracker.beginChange();
			changes.commit(change.state.generation, copy, batch);
			change.abort();
		}
		changes.observe({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
		if (rejected) changes.restore(batch);
		else {
			const change = tracker.beginChange();
			changes.commit(change.state.generation, copy, batch);
			tracker.adopt(change.prepare());
		}
		expect(tracker.value.generation.message?.content[0]).toMatchObject({ arguments: { prior: 0 } });
		const final: PartialMessage = structuredClone(partial);
		const change = tracker.beginChange();
		changes.commit(change.state.generation, final, changes.take(final));
		tracker.adopt(change.prepare());
		expect(tracker.value.generation.message).toEqual(final);
		expect(tracker.value.generation.message?.content[0]).toMatchObject({ arguments: { next: 1 } });
		expect(call.arguments).toEqual({ next: 1 });
	},
);
