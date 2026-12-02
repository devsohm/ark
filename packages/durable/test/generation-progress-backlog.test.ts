import { createAssistantMessageEventStream, createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { createRegistry, Runtime, LiveDoc, MemoryStorage, type Report } from "../src/index.ts";

test("a newer preview arriving during publication is emitted by the next progress timer", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		stream = createAssistantMessageEventStream(),
		timers: (() => void)[] = [],
		reports: Report[] = [];
	let requests = 0,
		offered = false;
	const previews: string[] = [];
	const one = fauxAssistantMessage("First preview", { stopReason: "pending" }),
		two = fauxAssistantMessage("Second preview", { stopReason: "pending" });
	models.setProvider({
		...provider.provider,
		streamSimple() {
			requests++;
			return stream;
		},
	});
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry: createRegistry(),
			settings: { compaction: { enabled: false }, progress: { partialIntervalMs: 1234 } },
			onReport: (r) => reports.push(r),
			setTimer(callback, delay) {
				if (delay === 1234) timers.push(callback);
				return () => {};
			},
		},
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		const observation = await runtime.observeDoc(
			LiveDoc,
			conversation.id,
			{
				advance(frame) {
					if (frame.kind !== "value") return;
					const message = frame.value.generation?.message;
					if (!message) return;
					const text = message.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
					previews.push(text);
					if (text === "First preview" && !offered) {
						offered = true;
						stream.push({ type: "text_delta", contentIndex: 0, delta: "Second preview", partial: two });
					}
				},
				end() {},
			},
			context,
		);
		try {
			const input = await conversation.submit({ type: "input", content: "Publish both previews" }, context);
			await vi.waitFor(() => expect(requests).toBe(1));
			stream.push({ type: "text_start", contentIndex: 0, partial: one });
			await vi.waitFor(() => expect(timers).toHaveLength(1));
			timers.shift()?.();
			await vi.waitFor(() => expect(previews).toContain("First preview"));
			await vi.waitFor(() => expect(timers).toHaveLength(1));
			timers.shift()?.();
			await vi.waitFor(() => expect(previews).toContain("Second preview"));
			expect(previews).toEqual(["First preview", "Second preview"]);
			stream.push({ type: "done", reason: "stop", message: fauxAssistantMessage("Final answer") });
			expect(await input.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			expect(reports).toEqual([]);
			expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		} finally {
			observation?.detach();
		}
	} finally {
		stream.end(fauxAssistantMessage("Closed"));
		await runtime.close(context);
	}
});
