import { expect, test } from "vitest";
import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import {
	Runtime,
	AgentDoc,
	MemoryStorage,
	defineTask,
	createRegistry,
	type ConversationId,
	type EnvTarget,
} from "../src/index.ts";

test.each([undefined, "/workspace"])("a task-only conversation passes cwd=%s to its environment", async (cwd) => {
	const targets: EnvTarget[] = [],
		storage = new MemoryStorage(),
		registry = createRegistry();
	const Task = defineTask<ConversationId, { phase: "inspect" }, null>({
		name: "task-only-environment",
		version: 1,
		initial: () => ({ phase: "inspect" }),
		phases: {
			async inspect(record, runtime, ctx) {
				expect(await runtime.env(ctx)).toBeUndefined();
				expect(await runtime.conversation(record.input, ctx)).toBeUndefined();
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	registry.install({ name: "task-only", tasks: [Task] });
	const runtime = await Runtime.open(
		storage,
		{
			models: createModels(),
			registry,
			env: (target) => {
				targets.push(target);
				return undefined;
			},
		},
		context,
	);
	try {
		const missing = await storage.mintId<ConversationId>();
		const conversation = await runtime.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		if (cwd !== undefined)
			await runtime.commit(async (tx) => {
				(await tx.doc(AgentDoc, conversation.id)).cwd = cwd;
			}, context);
		const task = await runtime.commit(
			(tx) => tx.createTask(Task, missing, { conversationId: conversation.id, ownership: { kind: "conversation" } }),
			context,
		);
		expect(await runtime.waitForTask(task, context)).toMatchObject({
			state: { status: "terminal", outcome: { status: "completed", result: null } },
		});
		expect(targets).toHaveLength(1);
		expect(targets[0]).toMatchObject({ conversationId: conversation.id, read: runtime });
		expect(Object.hasOwn(targets[0]!, "cwd")).toBe(cwd !== undefined);
		if (cwd !== undefined) expect(targets[0]?.cwd).toBe(cwd);
		expect(await runtime.usage(context)).toEqual({ models: {}, tools: {} });
	} finally {
		await runtime.close(context);
	}
});
