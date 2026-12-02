import { createModels, fauxProvider, fauxAssistantMessage } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	Runtime,
	MemoryStorage,
	createRegistry,
	defineTask,
	ROOT_CONVERSATION_ID,
	type DocumentId,
	type Report,
} from "../src/index.ts";
import { ensureProviderSessionId, ProviderDoc } from "../src/agents/provider-session.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

test("cancelling a generation during environment acquisition prevents a provider request", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		entered = Promise.withResolvers<void>(),
		reports: Report[] = [];
	models.setProvider(provider.provider);
	provider.setResponses([fauxAssistantMessage("Must not be consumed")]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry: createRegistry(),
			env: async (_id, ctx) => {
				entered.resolve();
				return await awaitWithContext(new Promise<undefined>(() => {}), ctx);
			},
			settings: { compaction: { enabled: false } },
			onReport: (r) => reports.push(r),
		},
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		const input = await conversation.submit({ type: "input", content: "Acquire the execution environment" }, context);
		await entered.promise;
		await conversation.abort(context);
		expect(await input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect(provider.state.callCount).toBe(0);
		expect(reports.filter((r) => r.kind === "host_error")).toEqual([]);
	} finally {
		await runtime.close(context);
	}
});

test("missing provider identity in a persisted document faults the task without inventing a session ID", async () => {
	const storage = new MemoryStorage(),
		id = await storage.mintId<DocumentId>();
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			{
				type: "document.create",
				record: {
					id,
					kind: ProviderDoc.definition.kind,
					scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
					history: "latest",
					fork: "initial",
				},
				content: { kind: "base", version: 1, value: {} },
			},
		],
		context,
	);
	const Work = defineTask<null, { phase: "run" }, string>({
		name: "read-provider-state",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime, ctx) {
				const value = await ensureProviderSessionId(runtime, ctx);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: value } }), ctx);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "provider-state", tasks: [Work] });
	const runtime = await Runtime.open(storage, { models: createModels(), registry }, context);
	try {
		const root = await runtime.root(context),
			task = await root.commit((tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }), context);
		runtime.resume();
		expect((await runtime.waitForTask(task, context)).state.outcome).toMatchObject({
			status: "faulted",
			error: { message: `Conversation ${root.id} has no provider session ID` },
		});
		expect(await runtime.snapshot(ProviderDoc, root.id, context)).toEqual({});
	} finally {
		await runtime.close(context);
	}
});
