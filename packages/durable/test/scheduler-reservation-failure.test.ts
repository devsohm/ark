import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { defineTask } from "../src/index.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";

test("a registry failure while reserving work closes the session before the task starts", async () => {
	let effects = 0;
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "reservation-failure",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime, ctx) {
				effects++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort() {},
	});
	const { session, scheduler, registry } = await open([Work]);
	const conversationId = await root(session);
	await session.commit(
		(tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" }, conversationId }),
		context,
	);
	await new Promise<void>((resolve) => setImmediate(resolve));
	const failure = new Error("Registry unavailable during reservation");
	const lookup = vi.spyOn(registry, "snapshot").mockImplementation(() => {
		throw failure;
	});
	try {
		scheduler.resume();
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		expect(session.failure?.error).toBe(failure);
		expect(effects).toBe(0);
		await expect(session.commit(() => {}, context)).rejects.toMatchObject({ cause: failure });
	} finally {
		lookup.mockRestore();
		await closeSchedulers();
	}
});
