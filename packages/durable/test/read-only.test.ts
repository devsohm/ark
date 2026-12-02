import { commitWrites } from "../src/conformance/commit-writes.ts";
import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, it } from "vitest";
import {
	createRegistry,
	Runtime,
	MemoryStorage,
	ReadOnlySession,
	ROOT_CONVERSATION_ID,
	type TaskId,
} from "../src/index.ts";
import { idFromNumber } from "../src/identifiers.ts";

it("reads live records without recovering, writing or emitting scheduling notifications", async () => {
	const storage = new MemoryStorage();
	const id = idFromNumber<TaskId<null>>(2);
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			{
				type: "task",
				value: {
					id,
					conversationId: ROOT_CONVERSATION_ID,
					kind: "unavailable",
					version: 1,
					input: null,
					background: false,
					abortRequested: false,
					abandonOnRestart: true,
					state: { status: "running", checkpoint: { phase: "wait" } },
				},
			},
		],
		context,
	);
	const wakes: unknown[] = [],
		reports: unknown[] = [];
	const runtime = await Runtime.open(
		storage,
		{
			models: createModels(),
			registry: createRegistry(),
			readOnly: true,
			onWake: (value) => wakes.push(value),
			onReport: ({ error }) => reports.push(error),
		},
		context,
	);
	try {
		const root = await runtime.root(context);
		expect((await runtime.getTask(id, context))?.state.status).toBe("running");
		expect((await runtime.getTask(id, context))?.restarts).toBeUndefined();
		expect((await runtime.inspect(context)).scheduling).toBe("paused");
		expect(runtime.wake()).toEqual({ active: false });
		expect(() => runtime.resume()).toThrow(ReadOnlySession);
		await expect(runtime.waitForIdle(context)).rejects.toBeInstanceOf(ReadOnlySession);
		await expect(root.abort(context)).rejects.toBeInstanceOf(ReadOnlySession);
		await expect(root.commit((tx) => tx.appendEntry(root.id, { kind: "note" }), context)).rejects.toBeInstanceOf(
			ReadOnlySession,
		);
		await expect(runtime.createConversation({ ownership: { kind: "ownerless" } }, context)).rejects.toBeInstanceOf(
			ReadOnlySession,
		);
		await expect(root.commit(() => 42, context)).resolves.toBe(42);
		expect(wakes).toEqual([]);
		expect(reports).toEqual([]);
	} finally {
		await runtime.close(context);
	}
});
it("refuses root creation in empty storage without failing reads", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry(), readOnly: true },
		context,
	);
	try {
		await expect(runtime.root(context)).rejects.toBeInstanceOf(ReadOnlySession);
		expect((await runtime.inspect(context)).scheduling).toBe("paused");
	} finally {
		await runtime.close(context);
	}
});
