import { expect, test } from "vitest";
import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { applyImmutable, type Op } from "@ark/core/json-changes";
import { createRegistry, Runtime, MemoryStorage, UsageDoc, type ConversationView, type Report } from "../src/index.ts";

test("a large mounted usage update replaces only that document and replays without losing history", async () => {
	const reports: Report[] = [],
		runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry: createRegistry(), onReport: (report) => reports.push(report) },
			context,
		);
	const usage = {
		input: 1,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 1,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const expected = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`model-${i}`, usage]));
	try {
		const root = await runtime.root(context);
		await root.commit(async (tx) => {
			await tx.doc(UsageDoc, root.id);
			await tx.appendEntry(root.id, { kind: "baseline" });
		}, context);
		const frames: { value: ConversationView; ops: readonly Op[] }[] = [];
		const observation = await runtime.observeConversation(
			root.id,
			{
				advance(frame) {
					if (frame.kind === "value") frames.push({ value: frame.value, ops: frame.ops });
				},
				end() {},
			},
			context,
		);
		try {
			const before = observation.value;
			await root.commit(async (tx) => {
				const state = await tx.doc(UsageDoc, root.id);
				for (const [name, value] of Object.entries(expected)) state.models[name] = value;
			}, context);
			expect(frames).toHaveLength(1);
			const frame = frames[0];
			if (!frame) throw new Error("The committed update was not observed");
			expect(frame.ops).toHaveLength(1);
			expect(frame.ops[0]?.slice(0, 2)).toEqual(["s", ["docs", UsageDoc.definition.kind]]);
			expect(frame.value.docs[UsageDoc.definition.kind]).toEqual({ models: expected, tools: {} });
			expect(frame.value.entries.map((entry) => entry.kind)).toEqual(["baseline"]);
			expect(applyImmutable(before, frame.ops)).toEqual(frame.value);
			expect(before.docs[UsageDoc.definition.kind]).toEqual({ models: {}, tools: {} });
			expect(reports).toEqual([]);
		} finally {
			observation.detach();
		}
	} finally {
		await runtime.close(context);
	}
});
