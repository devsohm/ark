import {
	createAssistantMessageEventStream,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	Type,
} from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	defineTool,
	Runtime,
	LiveDoc,
	MemoryStorage,
	ToolResultEntry,
	type Report,
} from "../src/index.ts";

test.each(["timestamp", "duration", "usage"] as const)(
	"a malformed %s in a provider preview reports its error and later valid progress still completes",
	async (fault) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		const stream = createAssistantMessageEventStream(),
			reports: Report[] = [];
		let requests = 0;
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
				registry,
				settings: { compaction: { enabled: false }, progress: { partialIntervalMs: 0 } },
				onReport: (report) => reports.push(report),
			},
			context,
		);
		try {
			const conversation = await runtime.root(context, {
				agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
			});
			const submission = await conversation.submit(
				{ type: "input", content: "Finish the answer despite a malformed preview" },
				context,
			);
			await vi.waitFor(() => expect(requests).toBe(1));
			const base = fauxAssistantMessage("Invalid preview", { stopReason: "pending" });
			const malformed =
				fault === "timestamp"
					? { ...base, timestamp: Number.NaN }
					: fault === "duration"
						? { ...base, durationMs: Infinity }
						: { ...base, usage: { ...base.usage, input: Number.NaN } };
			stream.push({ type: "start", partial: malformed });
			stream.push({ type: "text_start", contentIndex: 0, partial: malformed });
			await vi.waitFor(() => expect(reports).toHaveLength(1));
			expect(reports[0]?.error).toBeInstanceOf(TypeError);
			expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.generation?.message).toBeUndefined();
			const valid = fauxAssistantMessage("Recovered preview", { stopReason: "pending" });
			stream.push({ type: "text_start", contentIndex: 0, partial: valid });
			await vi.waitFor(async () =>
				expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.generation?.message?.content).toEqual(
					valid.content,
				),
			);
			const answer = fauxAssistantMessage("Complete answer");
			stream.push({ type: "text_end", contentIndex: 0, content: "Complete answer", partial: answer });
			stream.push({ type: "done", reason: "stop", message: answer });
			expect(await submission.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items.filter(
				AssistantEntry.is,
			);
			expect(
				entries
					.flatMap((entry) => entry.model ?? [])
					.filter((message) => message.role === "assistant")
					.flatMap((message) => message.content),
			).toEqual([{ type: "text", text: "Complete answer" }]);
			expect(requests).toBe(1);
			expect(reports).toHaveLength(1);
			expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		} finally {
			stream.end(fauxAssistantMessage("Closed"));
			await runtime.close(context);
		}
	},
);

test.each(['"not an object"', "[]", "1", "null"])(
	"an invalid streamed argument root %s does not replace the final validated tool arguments",
	async (fragment) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		const stream = createAssistantMessageEventStream(),
			reports: Report[] = [],
			received: string[] = [];
		let requests = 0;
		models.setProvider({
			...provider.provider,
			streamSimple(model, transcript, options) {
				return ++requests === 1 ? stream : provider.provider.streamSimple(model, transcript, options);
			},
		});
		registry.install({
			name: "echo",
			tools: [
				defineTool({
					name: "echo",
					description: "Echo validated text",
					parameters: Type.Object({ text: Type.String() }),
					async execute({ text }) {
						received.push(text);
						return { output: [{ type: "text", text }] };
					},
				}),
			],
		});
		provider.setResponses([
			(transcript) => {
				expect(transcript.messages).toContainEqual(
					expect.objectContaining({
						role: "toolResult",
						toolCallId: "preview-call",
						content: [{ type: "text", text: "saved" }],
					}),
				);
				return fauxAssistantMessage("Finished");
			},
		]);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{
				models,
				registry,
				settings: { compaction: { enabled: false }, progress: { partialIntervalMs: 0 } },
				onReport: (report) => reports.push(report),
			},
			context,
		);
		try {
			const conversation = await runtime.root(context, {
				agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
			});
			const submission = await conversation.submit(
				{ type: "input", content: "Execute the validated tool call" },
				context,
			);
			await vi.waitFor(() => expect(requests).toBe(1));
			const partial = fauxAssistantMessage([fauxToolCall("echo", {}, { id: "preview-call" })], {
				stopReason: "pending",
			});
			stream.push({ type: "start", partial });
			stream.push({ type: "toolcall_start", contentIndex: 0, partial });
			stream.push({ type: "toolcall_delta", contentIndex: 0, delta: fragment, partial });
			await vi.waitFor(async () =>
				expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.generation?.message?.content).toEqual(
					partial.content,
				),
			);
			const call = fauxToolCall("echo", { text: "saved" }, { id: "preview-call" });
			const answer = fauxAssistantMessage([call], { stopReason: "toolUse" });
			stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: answer });
			stream.push({ type: "done", reason: "toolUse", message: answer });
			expect(await submission.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			expect(received).toEqual(["saved"]);
			expect(requests).toBe(2);
			expect(reports).toEqual([]);
			const results = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items.filter(
				ToolResultEntry.is,
			);
			expect(results).toHaveLength(1);
			expect(results[0]?.model?.[0]).toMatchObject({ role: "toolResult", toolCallId: "preview-call", isError: false });
			expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		} finally {
			stream.end(fauxAssistantMessage("Closed"));
			await runtime.close(context);
		}
	},
);
