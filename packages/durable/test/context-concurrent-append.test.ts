import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineTask, Runtime, MemoryStorage, type EntryRecord } from "../src/index.ts";

test("a context read racing an appended entry cannot leave later task reads at the older tail", async () => {
	for (let delay = 0; delay < 128; delay++) {
		class Storage extends MemoryStorage {
			afterScan: (() => void) | undefined;
			override async scanEntries(...args: Parameters<MemoryStorage["scanEntries"]>) {
				const page = await super.scanEntries(...args);
				const afterScan = this.afterScan;
				this.afterScan = undefined;
				afterScan?.();
				if (afterScan) for (let step = 0; step < delay; step++) await Promise.resolve();
				return page;
			}
		}
		let appended: Promise<EntryRecord> | undefined, append: (() => Promise<EntryRecord>) | undefined;
		const task = defineTask<null, { phase: "read" }, string[]>({
			name: "concurrent-context",
			version: 1,
			initial: () => ({ phase: "read" }),
			phases: {
				async read(record, runtime, ctx) {
					storage.afterScan = () => {
						if (!append) throw new Error("The concurrent writer did not open");
						appended = append();
					};
					const first = await runtime.context(record.conversationId, ctx);
					expect(first.entries.map((entry) => entry.kind)).toContain("before");
					if (!appended) throw new Error("The initial context read did not reach storage");
					await appended;
					const current = await runtime.context(record.conversationId, ctx);
					await runtime.commit(
						() => ({
							status: "terminal",
							outcome: { status: "completed", result: current.entries.map((entry) => entry.kind) },
						}),
						ctx,
					);
				},
			},
			async abort() {},
		});
		const storage = new Storage(),
			registry = createRegistry();
		registry.install({ name: "concurrent-context", tasks: [task] });
		const runtime = await Runtime.open(storage, { registry, models: createModels() }, context);
		try {
			const conversation = await runtime.root(context);
			await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "before" }), context);
			append = async () => {
				return conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "after" }), context);
			};
			const id = await conversation.commit(
				(tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }),
				context,
			);
			runtime.resume();
			expect((await runtime.waitForTask(id, context)).state.outcome, `microtask delay ${delay}`).toEqual({
				status: "completed",
				result: ["before", "after"],
			});
		} finally {
			await appended;
			await runtime.close(context);
		}
	}
});
