import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { awaitWithContext, BACKGROUND_CONTEXT as context, withAbortSignal } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	ConversationBusy,
	ConversationIdle,
	createRegistry,
	defineExtension,
	defineTool,
	Runtime,
	type RuntimeSettings,
	InboxDoc,
	MemoryStorage,
} from "../src/index.ts";

async function scenario(settings: RuntimeSettings = {}) {
	const models = createModels();
	const provider = fauxProvider();
	models.setProvider(provider.provider);
	const registry = createRegistry();
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models, registry, settings: { compaction: { enabled: false }, ...settings }, now: () => 42 },
		context,
	);
	const conversation = await runtime.root(context, {
		agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
	});
	return { runtime, conversation, provider, registry };
}

test("one-at-a-time steering keeps the second queued input for its own answer", async () => {
	const { runtime, conversation, provider } = await scenario({ steeringMode: "one-at-a-time" });
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	provider.setResponses([
		async () => {
			entered.resolve();
			await release.promise;
			return fauxAssistantMessage("Initial answer");
		},
		fauxAssistantMessage("First steer answered"),
		fauxAssistantMessage("Second steer answered"),
	]);
	try {
		const first = await conversation.submit({ type: "input", content: "Original" }, context);
		await entered.promise;
		const one = await conversation.submit({ type: "input", content: "Steer one", whenBusy: "steer" }, context),
			two = await conversation.submit({ type: "input", content: "Steer two", whenBusy: "steer" }, context);
		release.resolve();
		const results = await Promise.all([first.wait(context), one.wait(context), two.wait(context)]);
		expect(results).toMatchObject([{ status: "done" }, { status: "done" }, { status: "done" }]);
		expect(
			new Set(
				results.map((result) => (result.status === "done" && result.type !== "write" ? result.answer : undefined)),
			).size,
		).toBe(3);
		expect(provider.state.callCount).toBe(3);
		expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([]);
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("an idle write drains retained context writes without starting another model call", async () => {
	const { runtime, conversation, provider } = await scenario();
	const entered = Promise.withResolvers<void>();
	provider.setResponses([
		async (_request, options) => {
			entered.resolve();
			await awaitWithContext(new Promise<void>(() => {}), { ...context, abortSignal: options?.signal });
			return fauxAssistantMessage("Cancelled answer");
		},
	]);
	try {
		const first = await conversation.submit({ type: "input", content: "Start" }, context);
		await entered.promise;
		const retained = await conversation.submit(
			{
				type: "write",
				entry: { kind: "context-note", model: [{ role: "user", content: "Retained context", timestamp: 1 }] },
			},
			context,
		);
		expect(await retained.status(context)).toMatchObject({ status: "queued" });
		await conversation.abort(context);
		expect(await first.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		const next = await conversation.submit(
			{
				type: "write",
				entry: { kind: "context-note", model: [{ role: "user", content: "New context", timestamp: 2 }] },
			},
			context,
		);
		expect(await retained.wait(context)).toMatchObject({ status: "done" });
		expect(await next.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		expect(provider.state.callCount).toBe(1);
		const notes = (await conversation.entries({ order: "ascending" }, 20, undefined, context)).items.filter(
			(entry) => entry.kind === "context-note",
		);
		expect(notes.map((entry) => entry.model)).toEqual([
			[{ role: "user", content: "Retained context", timestamp: 1 }],
			[{ role: "user", content: "New context", timestamp: 2 }],
		]);
		expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([]);
	} finally {
		await runtime.close(context);
	}
});

test("custom inputs admit only entry metadata and deduplicate before checking busy policy", async () => {
	const { runtime, conversation, provider } = await scenario();
	const release = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	provider.setResponses([
		async () => {
			entered.resolve();
			await release.promise;
			return fauxAssistantMessage("Complete");
		},
	]);
	try {
		for (const kind of ["", "ark.private"])
			await expect(
				conversation.submit({ type: "input", content: "Invalid", entry: { kind } }, context),
			).rejects.toBeInstanceOf(TypeError);
		expect((await conversation.entries({}, 10, undefined, context)).items).toEqual([]);
		const entry = {
			kind: "chat.received",
			data: { channel: "inbox" },
			head: "self" as const,
			model: [{ role: "user" as const, content: "Ignored", timestamp: 0 }],
		};
		const first = await conversation.submit({ type: "input", content: "Actual", requestId: "first", entry }, context);
		await entered.promise;
		expect(
			(
				await conversation.submit(
					{ type: "input", content: "Duplicate", requestId: "first", whenBusy: "reject" },
					context,
				)
			).id,
		).toBe(first.id);
		await expect(
			conversation.submit({ type: "input", content: "Rejected", whenBusy: "reject" }, context),
		).rejects.toBeInstanceOf(ConversationBusy);
		await expect(
			conversation.submit({ type: "write", requestId: "first", entry: { kind: "note" } }, context),
		).rejects.toThrow("submission of type input");
		const saved = (await conversation.entries({}, 10, undefined, context)).items;
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({
			kind: "chat.received",
			data: { channel: "inbox" },
			model: [{ role: "user", content: "Actual", timestamp: 42 }],
		});
		expect(saved[0]).not.toHaveProperty("head");
		release.resolve();
		expect(await first.wait(context)).toMatchObject({ status: "done" });
		expect(await first.abort(context)).toBe("settled");
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("tool boundaries place all selected steers before follow-ups run at the final boundary", async () => {
	const { runtime, conversation, provider, registry } = await scenario({ steeringMode: "all", followUpMode: "all" });
	const release = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	registry.install(
		defineExtension({
			name: "held-tool",
			tools: [
				defineTool({
					name: "wait",
					description: "Wait for release",
					parameters: Type.Object({}),
					execute: async () => {
						entered.resolve();
						await release.promise;
						return { output: [] };
					},
				}),
			],
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("wait", {})], { stopReason: "toolUse" }),
		fauxAssistantMessage("Steers answered"),
		fauxAssistantMessage("Follow-ups answered"),
	]);
	try {
		const first = await conversation.submit({ type: "input", content: "Run tool" }, context);
		await entered.promise;
		const follow = await conversation.submit({ type: "input", content: "Follow" }, context);
		const steer = await conversation.submit({ type: "input", content: "Steer one", whenBusy: "steer" }, context);
		const steerAgain = await conversation.submit({ type: "input", content: "Steer two", whenBusy: "steer" }, context);
		const followAgain = await conversation.submit({ type: "input", content: "Follow again" }, context);
		release.resolve();
		const answered = await first.wait(context);
		const followed = await follow.wait(context);
		expect(answered).toMatchObject({ status: "done" });
		expect(followed).toMatchObject({ status: "done" });
		if (
			answered.status !== "done" ||
			answered.type === "write" ||
			followed.status !== "done" ||
			followed.type === "write"
		)
			throw new Error("Expected answered inputs");
		for (const item of [steer, steerAgain])
			expect(await item.wait(context)).toMatchObject({ status: "done", answer: answered.answer });
		expect(await followAgain.wait(context)).toMatchObject({ status: "done", answer: followed.answer });
		expect(followed.answer).not.toBe(answered.answer);
		const inputs = (await conversation.entries({ order: "ascending" }, 30, undefined, context)).items.flatMap(
			(entry) => entry.model?.filter((message) => message.role === "user").map((message) => message.content) ?? [],
		);
		expect(inputs).toEqual(["Run tool", "Steer one", "Steer two", "Follow", "Follow again"]);
		expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([]);
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("cancelling a wait preserves queued work and close rejects a pending wait", async () => {
	const { runtime, conversation, provider } = await scenario();
	const release = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	provider.setResponses([
		async () => {
			entered.resolve();
			await release.promise;
			return fauxAssistantMessage("Complete");
		},
	]);
	try {
		const first = await conversation.submit({ type: "input", content: "Working" }, context);
		await entered.promise;
		const queued = await conversation.submit({ type: "input", content: "Later" }, context);
		const abort = new AbortController();
		const reason = new Error("Stop waiting only");
		const waiting = expect(queued.wait({ ...context, abortSignal: abort.signal })).rejects.toBe(reason);
		abort.abort(reason);
		await waiting;
		expect(await queued.status(context)).toMatchObject({ status: "queued" });
		expect(await first.abort(context)).toBe("already_placed");
		expect(await queued.abort(context)).toBe("aborted");
		expect(await queued.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([]);
		const interrupted = expect(first.wait(context)).rejects.toThrow("Runtime is closed");
		const closing = runtime.close(context);
		release.resolve();
		await closing;
		await interrupted;
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("a queued reset precedes a custom input and makes an older summary stale", async () => {
	const { runtime, conversation, provider } = await scenario();
	const release = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	provider.setResponses([
		async () => {
			entered.resolve();
			await release.promise;
			return fauxAssistantMessage("Before reset");
		},
		fauxAssistantMessage("After reset"),
	]);
	try {
		const first = await conversation.submit({ type: "input", content: "Original" }, context);
		await entered.promise;
		const target = (await conversation.entries({}, 10, undefined, context)).items[0]!;
		const metadata = { kind: "chat.followup", data: { channel: "saved" } };
		const next = await conversation.submit({ type: "input", content: "After", entry: metadata }, context);
		metadata.data.channel = "changed";
		await conversation.reset(undefined, context);
		const summary = await conversation.submit({ type: "write", entry: { kind: "summary", head: target.id } }, context);
		const note = await conversation.submit(
			{ type: "write", entry: { kind: "note", data: "After the reset" } },
			context,
		);
		expect(await note.status(context)).toMatchObject({ status: "queued" });
		release.resolve();
		await first.wait(context);
		expect(await next.wait(context)).toMatchObject({ status: "done" });
		expect(await summary.wait(context)).toMatchObject({ status: "unanswered", reason: "stale" });
		expect(await note.wait(context)).toMatchObject({ status: "done" });
		const entries = (await conversation.entries({ order: "ascending" }, 20, undefined, context)).items.filter(
			(entry) => entry.kind !== "ark.system",
		);
		expect(entries.map((entry) => entry.kind)).toEqual([
			"ark.user",
			"ark.assistant",
			"ark.reset",
			"note",
			"chat.followup",
			"ark.assistant",
		]);
		expect(entries[4]).toMatchObject({
			data: { channel: "saved" },
			model: [{ role: "user", content: "After", timestamp: 42 }],
		});
		expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([]);
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test.each(["steer", "followUp"] as const)(
	"an abort retains opted-in %s inputs until the next run",
	async (whenBusy) => {
		const { runtime, conversation, provider } = await scenario();
		const entered = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		provider.setResponses([
			async (_request, options) => {
				entered.resolve();
				await awaitWithContext(release.promise, options?.signal ? withAbortSignal(options.signal, context) : context);
				return fauxAssistantMessage("Interrupted");
			},
		]);
		try {
			const running = await conversation.submit({ type: "input", content: "Start" }, context);
			await entered.promise;
			const withdrawn = await conversation.submit({ type: "input", content: "Discard", whenBusy }, context);
			const retained = await conversation.submit(
				{
					type: "input",
					content: "Saved",
					whenBusy,
					onAbort: "keep",
					entry: { kind: "agent.report", data: { task: 7 } },
				},
				context,
			);
			const explicit = await conversation.submit(
				{ type: "input", content: "Withdraw explicitly", onAbort: "keep" },
				context,
			);
			expect(await explicit.abort(context)).toBe("aborted");
			await conversation.abort(context);
			expect(await running.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
			expect(await withdrawn.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
			expect(await explicit.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
			expect(await retained.status(context)).toMatchObject({ status: "queued" });
			expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([
				{
					id: retained.id,
					mode: whenBusy,
					content: "Saved",
					onAbort: "keep",
					entry: { kind: "agent.report", data: { task: 7 } },
				},
			]);
			release.resolve();
			provider.setResponses([fauxAssistantMessage("Report handled"), fauxAssistantMessage("New input handled")]);
			const next = await conversation.submit({ type: "input", content: "Resume" }, context);
			expect(await retained.wait(context)).toMatchObject({ status: "done" });
			expect(await next.wait(context)).toMatchObject({ status: "done" });
			const entries = (await conversation.entries({ order: "ascending" }, 30, undefined, context)).items;
			expect(entries.find((entry) => entry.kind === "agent.report")).toMatchObject({
				data: { task: 7 },
				model: [{ role: "user", content: "Saved" }],
			});
			expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([]);
		} finally {
			release.resolve();
			await runtime.close(context);
		}
	},
);

test.each(["keep", "continue", "withdraw"] as const)(
	"a failed run applies the %s policy to queued inputs and preserves writes",
	async (policy) => {
		const { runtime, conversation, provider } = await scenario({ afterFailedRun: policy });
		const release = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		provider.setResponses([
			async () => {
				entered.resolve();
				await release.promise;
				return fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid request" });
			},
			fauxAssistantMessage("Recovered"),
		]);
		try {
			const first = await conversation.submit({ type: "input", content: "Fail once" }, context);
			await entered.promise;
			const queued = await conversation.submit(
				{ type: "input", content: "Next", entry: { kind: "chat.next" }, onAbort: "keep" },
				context,
			);
			const write = await conversation.submit(
				{
					type: "write",
					entry: { kind: "context.note", model: [{ role: "user", content: "Additional context", timestamp: 1 }] },
				},
				context,
			);
			release.resolve();
			expect(await first.wait(context)).toMatchObject({ status: "unanswered", reason: "model_error" });
			await runtime.waitForIdle(context);
			if (policy === "continue") {
				expect(await queued.wait(context)).toMatchObject({ status: "done" });
			} else {
				expect(await queued.status(context)).toMatchObject(
					policy === "keep" ? { status: "queued" } : { status: "unanswered", reason: "run_failed" },
				);
				expect(await write.status(context)).toMatchObject({ status: "queued" });
				await expect(
					conversation.submit({ type: "input", content: "Do not restart", whenIdle: "reject" }, context),
				).rejects.toBeInstanceOf(ConversationIdle);
				const continuation = await conversation.submit({ type: "continue" }, context);
				expect(await continuation.wait(context)).toMatchObject({ status: "done" });
			}
			expect(await write.wait(context)).toMatchObject({ status: "done" });
			expect(await queued.status(context)).toMatchObject({ status: policy === "withdraw" ? "unanswered" : "done" });
			expect((await runtime.snapshot(InboxDoc, conversation.id, context))?.items).toEqual([]);
		} finally {
			release.resolve();
			await runtime.close(context);
		}
	},
);
