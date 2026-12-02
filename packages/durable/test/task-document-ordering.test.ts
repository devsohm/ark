import { setImmediate } from "node:timers/promises";
import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineDoc, defineTask, Runtime, MemoryStorage } from "../src/index.ts";

test("task completion waits for an earlier document creation and retires its committed incarnation", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		started = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>(),
		finishing = Promise.withResolvers<void>();
	const Progress = defineDoc({
		kind: "pending-task-document",
		version: 1,
		scope: "task",
		checkpointWhen: () => false,
		initial: () => ({ count: 0 }),
	});
	class Storage extends MemoryStorage {
		armed = false;
		creations = 0;
		retirements = 0;
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			const pause = this.armed && args[0].some((batch) => batch.some((write) => write.type === "document.create"));
			if (pause) this.armed = false;
			const result = await super.commit(...args);
			for (const batch of args[0])
				for (const write of batch) {
					if (write.type === "document.create" && write.record.kind === Progress.definition.kind) this.creations++;
					if (write.type === "document.retire") this.retirements++;
				}
			if (pause) {
				entered.resolve();
				await release.promise;
			}
			return result;
		}
	}
	let completed = false;
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "finish-after-document",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				started.resolve();
				await finish.promise;
				finishing.resolve();
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
				completed = true;
			},
		},
		abort: async () => {},
	});
	const storage = new Storage(),
		registry = createRegistry();
	registry.install({ name: "work", tasks: [Work] });
	const runtime = await Runtime.open(storage, { models: createModels(), registry }, context);
	let writing: Promise<void> | undefined;
	try {
		const taskId = await runtime.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			return tx.createTask(Work, null, { conversationId: conversation.id, ownership: { kind: "conversation" } });
		}, context);
		runtime.resume();
		await started.promise;
		storage.armed = true;
		writing = runtime.commit(async (tx) => {
			(await tx.doc(Progress, taskId)).count = 7;
		}, context);
		await entered.promise;
		finish.resolve();
		await finishing.promise;
		await setImmediate();
		expect(completed).toBe(false);
		release.resolve();
		await writing;
		expect((await runtime.waitForTask(taskId, context)).state).toEqual({
			status: "terminal",
			outcome: { status: "completed", result: null },
		});
		expect(await runtime.snapshot(Progress, taskId, context)).toBeUndefined();
		expect(
			await storage.scanDocuments({ scope: { kind: "task", taskId }, at: "current" }, 10, undefined, context),
		).toEqual({ items: [] });
		expect({ creations: storage.creations, retirements: storage.retirements }).toEqual({
			creations: 1,
			retirements: 1,
		});
	} finally {
		release.resolve();
		finish.resolve();
		await Promise.allSettled(writing ? [writing] : []);
		await runtime.close(context);
	}
});
