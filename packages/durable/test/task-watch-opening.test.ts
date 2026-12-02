import { createModels } from "@ark/ai";
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	createRegistry,
	defineDoc,
	defineTask,
	Runtime,
	MemoryStorage,
	type DocumentWatch,
	type JsonObject,
	type Report,
	type TaskRuntime,
} from "../src/index.ts";

test.each([false, true])(
	"a watch opening after its task ends releases any created observer, document present=%s",
	async (present) => {
		const Count = defineDoc({
			kind: "opening-watch-count",
			version: 1,
			scope: "session",
			initial: () => ({ count: 0 }),
			checkpointWhen: () => false,
		});
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const captured = Promise.withResolvers<{
			runtime: TaskRuntime<null, { phase: "run" }, null, object>;
			result: Promise<{ value: DocumentWatch<JsonObject> | undefined } | { error: unknown }>;
		}>();
		const Read = defineTask<null, { phase: "run" }, null>({
			name: "opening-watch-task",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run(_record, runtime, call) {
					const result = runtime.watchDoc(Count, context).then(
						(value) => ({ value }),
						(error: unknown) => ({ error }),
					);
					captured.resolve({ runtime, result });
					await awaitWithContext(finish.promise, call);
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), call);
				},
			},
			abort: async (_record, runtime, call) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), call);
			},
		});
		const registry = createRegistry();
		registry.install({ name: "opening-watch", tasks: [Read] });
		const reports: Report[] = [];
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry, onReport: (report) => reports.push(report) },
			context,
		);
		const watchDoc = runtime.watchDoc.bind(runtime);
		let opened: DocumentWatch<JsonObject> | undefined;
		const delayed = vi.spyOn(runtime, "watchDoc").mockImplementationOnce(async (...args) => {
			opened = await watchDoc(...args);
			entered.resolve();
			await release.promise;
			return opened;
		});
		try {
			if (present) await runtime.commit((tx) => tx.doc(Count), context);
			const conversation = await runtime.root(context);
			const id = await conversation.commit(
				(tx) => tx.createTask(Read, null, { ownership: { kind: "conversation" } }),
				context,
			);
			runtime.resume();
			const { runtime: taskRuntime, result } = await captured.promise;
			await entered.promise;
			expect(opened !== undefined).toBe(present);
			finish.resolve();
			expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: null });
			await vi.waitFor(() => expect(taskRuntime.signal.aborted).toBe(true));
			release.resolve();
			if (present) {
				expect(await result).toMatchObject({
					error: expect.objectContaining({ message: expect.stringContaining("invocation has ended") }),
				});
				expect(await opened!.closed).toEqual({ kind: "stopped" });
			} else expect(await result).toEqual({ value: undefined });
			expect(delayed).toHaveBeenCalledTimes(1);
			await expect(taskRuntime.watchDoc(Count, context)).rejects.toThrow("invocation has ended");
			expect(delayed).toHaveBeenCalledTimes(1);
			delayed.mockRestore();
			await runtime.commit(async (tx) => {
				(await tx.doc(Count)).count = 9;
			}, context);
			expect(await runtime.snapshot(Count, context)).toEqual({ count: 9 });
			expect(reports).toEqual([]);
		} finally {
			release.resolve();
			finish.resolve();
			delayed.mockRestore();
			await runtime.close(context);
		}
	},
);
