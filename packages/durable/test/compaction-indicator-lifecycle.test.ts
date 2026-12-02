import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, Runtime, LiveDoc, MemoryStorage } from "../src/index.ts";
import { createCompaction } from "../src/agents/compaction.ts";

test("a compaction whose indicator was removed cannot remove another pending compaction's status", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	try {
		const root = await runtime.root(context);
		const [hidden, visible] = await root.commit(async (tx) => {
			const hidden = await createCompaction(tx, root.id, { reason: "manual" }),
				visible = await createCompaction(tx, root.id, { reason: "manual" });
			const live = await tx.doc(LiveDoc, root.id);
			live.compactions = live.compactions?.filter((item) => item.taskId !== hidden);
			return [hidden, visible] as const;
		}, context);
		runtime.resume();
		for (const id of [hidden, visible])
			expect((await runtime.waitForTask(id, context)).state.outcome).toMatchObject({
				status: "failed",
				error: { detail: { reason: "no_model" } },
			});
		const live = await runtime.snapshot(LiveDoc, root.id, context);
		expect(live?.compactions).toBeUndefined();
		expect(live?.compactionFailure).toMatchObject({ taskId: visible, trigger: "manual" });
	} finally {
		await runtime.close(context);
	}
});
