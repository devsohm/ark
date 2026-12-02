import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import type { Message, TranscriptContext } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	AssistantEntry,
	createRegistry,
	defineExtension,
	GenerationTask,
	Runtime,
	hook,
	MemoryStorage,
	LiveDoc,
	UserEntry,
} from "../src/index.ts";

test.each([false, true])(
	"a queued write preserves a yield continuation only when it keeps the context head (new head=%s)",
	async (newHead) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		models.setProvider(provider.provider);
		let yields = 0;
		registry.install(
			defineExtension({
				name: "continuation",
				hooks: [
					hook(GenerationTask, {
						onYield() {
							if (yields++ === 0) return { kind: "continue", continue: "Continue the original work" };
						},
					}),
				],
			}),
		);
		const entered = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		provider.setResponses([
			async () => {
				entered.resolve();
				await release.promise;
				return fauxAssistantMessage("First answer");
			},
			fauxAssistantMessage("Continued answer"),
		]);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models, registry, settings: { compaction: { enabled: false } } },
			context,
		);
		try {
			const conversation = await runtime.root(context, {
				agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
			});
			const original = await conversation.submit({ type: "input", content: "Original work" }, context);
			await entered.promise;
			const written = await conversation.submit(
				{
					type: "write",
					entry: {
						kind: "saved.note",
						model: [{ role: "user", content: "Committed note", timestamp: 1 }],
						...(newHead ? { head: "self" } : {}),
					},
				},
				context,
			);
			expect(await written.status(context)).toMatchObject({ status: "queued" });
			release.resolve();
			expect(await original.wait(context)).toMatchObject({ status: "done" });
			expect(await written.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			expect(provider.state.callCount).toBe(newHead ? 1 : 2);
			expect(yields).toBe(newHead ? 1 : 2);
			const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
			const note = entries.find((entry) => entry.kind === "saved.note");
			expect(note).toBeDefined();
			expect(note?.head).toBe(newHead ? note?.id : undefined);
			expect(
				entries
					.filter(AssistantEntry.is)
					.flatMap((entry) => entry.model ?? [])
					.filter((message) => message.role === "assistant")
					.flatMap((message) => message.content),
			).toEqual(
				(newHead ? ["First answer"] : ["First answer", "Continued answer"]).map((text) => ({ type: "text", text })),
			);
			expect(
				entries
					.filter(UserEntry.is)
					.flatMap((entry) => entry.model ?? [])
					.map((message) => message.content),
			).toEqual(newHead ? ["Original work"] : ["Original work", "Continue the original work"]);
			expect(await runtime.snapshot(LiveDoc, conversation.id, context)).toEqual({});
		} finally {
			release.resolve();
			await runtime.close(context);
		}
	},
);

test("request transforms compose without rewriting history and a yield continuation remains in the same submission", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	let yields = 0;
	const observed: string[] = [],
		requests: (readonly Message[])[] = [];
	const first = defineExtension({
		name: "first",
		hooks: [
			hook(GenerationTask, {
				beforeRequest({ messages }) {
					return { messages: [...messages, { role: "user", content: "private request context", timestamp: 1 }] };
				},
				afterResponse(message) {
					observed.push(message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""));
				},
				onYield() {
					if (yields++ === 0) return { kind: "continue", continue: "follow-up work" };
				},
			}),
		],
	});
	const second = defineExtension({
		name: "second",
		hooks: [
			hook(GenerationTask, {
				beforeRequest({ messages }) {
					expect(messages.at(-1)).toMatchObject({ role: "user", content: "private request context" });
					return { messages: [...messages, { role: "user", content: "final request context", timestamp: 2 }] };
				},
				onYield() {
					return undefined;
				},
			}),
		],
	});
	registry.install(first);
	registry.install(second);
	provider.setResponses(
		["first answer", "final answer"].map((answer) => (request: TranscriptContext) => {
			requests.push([...request.messages]);
			expect(request.messages.at(-1)).toMatchObject({ role: "user", content: "final request context" });
			return fauxAssistantMessage(answer);
		}),
	);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: "faux", modelId: provider.getModel().id } },
		});
		const receipt = await conversation.submit(
			{ type: "input", content: "original request", requestId: "logical-turn" },
			context,
		);
		expect(await receipt.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		expect(observed).toEqual(["first answer", "final answer"]);
		expect(requests).toHaveLength(2);
		const users = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items.filter(
			UserEntry.is,
		);
		expect(users.flatMap((entry) => entry.model ?? []).map((message) => message.content)).toEqual([
			"original request",
			"follow-up work",
		]);
		expect(
			(await conversation.submit({ type: "input", content: "duplicate", requestId: "logical-turn" }, context)).id,
		).toBe(receipt.id);
		expect(provider.state.callCount).toBe(2);
	} finally {
		await runtime.close(context);
	}
});
