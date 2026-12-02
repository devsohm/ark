import { createModels, fauxAssistantMessage, fauxProvider, registerSessionResourceCleanup } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import {
	createRegistry,
	defineExtension,
	GenerationTask,
	Runtime,
	hook,
	MemoryStorage,
	type Report,
} from "@ark/durable";
import { expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession } from "../src/index.ts";
import { ProviderDoc } from "../src/agents/provider-session.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

test("a changed provider-session document is checkpointed and retained on reopening", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-provider-document-"));
	try {
		const file = join(directory, "session.sqlite");
		const session = createSession(await openNodeSqliteStorage(file));
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		try {
			await session.commit((tx) => tx.doc(ProviderDoc, conversation.id), context);
			await session.commit(async (tx) => {
				(await tx.doc(ProviderDoc, conversation.id)).sessionId = "chosen-provider-session";
			}, context);
			expect(await session.snapshot(ProviderDoc, conversation.id, context)).toEqual({
				sessionId: "chosen-provider-session",
			});
		} finally {
			await session.close(context);
		}
		const reopened = createSession(await openNodeSqliteStorage(file));
		try {
			expect(await reopened.snapshot(ProviderDoc, conversation.id, context)).toEqual({
				sessionId: "chosen-provider-session",
			});
		} finally {
			await reopened.close(context);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test.each([false, true])(
	"closing a Runtime releases only its used provider sessions after requests end (active=%s)",
	async (active) => {
		const provider = fauxProvider(),
			models = createModels(),
			registry = createRegistry();
		models.setProvider(provider.provider);
		const sessions: string[] = [],
			cleaned: Array<string | undefined> = [];
		let inRequest = false;
		provider.setResponses([
			async (_messages, options) => {
				if (!options?.sessionId) throw new Error("Missing provider session identity");
				sessions.push(options.sessionId);
				inRequest = true;
				try {
					if (active)
						await new Promise<void>((resolve) =>
							options.signal?.addEventListener("abort", () => resolve(), { once: true }),
						);
					return fauxAssistantMessage("complete");
				} finally {
					inRequest = false;
				}
			},
		]);
		const unsubscribe = registerSessionResourceCleanup((id) => {
			expect(inRequest).toBe(false);
			cleaned.push(id);
		});
		const idle = await Runtime.open(new MemoryStorage(), { models, registry }, context);
		const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);
		try {
			const model = provider.getModel();
			const conversation = await runtime.root(context, {
				agent: { model: { provider: model.provider, modelId: model.id } },
			});
			const submitted = await conversation.submit({ type: "input", content: "request" }, context);
			if (active) await vi.waitFor(() => expect(inRequest).toBe(true));
			else expect((await submitted.wait(context)).status).toBe("done");
			await idle.close(context);
			expect(cleaned).toEqual([]);
			await runtime.close(context);
			expect(cleaned).toEqual(sessions);
			expect(cleaned).toHaveLength(1);
		} finally {
			await idle.close(context);
			await runtime.close(context);
			unsubscribe();
		}
	},
);

test.each([false, true])("provider body hooks survive resends and retries (throwing observer: %s)", async (throws) => {
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	const sent: unknown[] = [],
		observed: unknown[] = [],
		reports: Report[] = [];
	let attempts = 0;
	registry.install(
		defineExtension({
			name: "request-start",
			hooks: [
				hook(GenerationTask, {
					beforeRequest: () => {
						attempts++;
						return undefined;
					},
					beforeProviderRequest: ({ model, payload }) => {
						observed.push([model.id, payload]);
						return { payload: { before: payload } };
					},
				}),
			],
		}),
	);
	registry.install(
		defineExtension({
			name: "request-observer",
			hooks: [
				hook(GenerationTask, {
					beforeProviderRequest: ({ payload }) => {
						observed.push(payload);
						if (throws) throw new Error("observer failed");
						return undefined;
					},
				}),
			],
		}),
	);
	registry.install(
		defineExtension({
			name: "request-end",
			hooks: [
				hook(GenerationTask, {
					beforeProviderRequest: async ({ payload }) => ({ payload: { after: payload } }),
				}),
			],
		}),
	);
	provider.setResponses([
		async (_messages, options, _state, model) => {
			const send = options?.onPayload;
			if (!send) throw new Error("Provider request callback is missing");
			sent.push(await send("first-body", model), await send("resend-body", model));
			return fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 temporarily unavailable" });
		},
		async (_messages, options, _state, model) => {
			const send = options?.onPayload;
			if (!send) throw new Error("Provider request callback is missing");
			sent.push(await send("retry-body", model));
			return fauxAssistantMessage("complete");
		},
	]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry,
			settings: { retry: { maxRetries: 1, baseDelayMs: 1 }, compaction: { enabled: false } },
			onReport: (report) => reports.push(report),
		},
		context,
	);
	try {
		const model = provider.getModel();
		const conversation = await runtime.root(context, {
			agent: { model: { provider: model.provider, modelId: model.id } },
		});
		expect(
			await (await conversation.submit({ type: "input", content: "request" }, context)).wait(context),
		).toMatchObject({ status: "done" });
		expect(attempts).toBe(2);
		expect(sent).toEqual(["first-body", "resend-body", "retry-body"].map((body) => ({ after: { before: body } })));
		expect(observed).toEqual(
			["first-body", "resend-body", "retry-body"].flatMap((body) => [[model.id, body], { before: body }]),
		);
		expect(reports.filter((report) => report.kind === "extension_error").map((report) => report.extension)).toEqual(
			throws ? ["request-observer", "request-observer", "request-observer"] : [],
		);
	} finally {
		await runtime.close(context);
	}
});
