import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createRegistry, createSession, defineDoc, defineTask, Runtime } from "../src/index.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

test("shutdown rejects a pending task watch and retains the document and task checkpoint", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-task-watch-shutdown-"));
	const path = join(directory, "session.sqlite");
	const State = defineDoc({
		kind: "shutdown-watch-state",
		version: 1,
		scope: "session",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const released = Promise.withResolvers<void>(),
		reading = Promise.withResolvers<void>(),
		started = Promise.withResolvers<AbortSignal>(),
		finished = Promise.withResolvers<{ kind: "returned" } | { kind: "rejected"; error: unknown }>();
	try {
		const seed = createSession(await openNodeSqliteStorage(path));
		try {
			await seed.commit(async (tx) => {
				(await tx.doc(State)).count = 7;
			}, context);
		} finally {
			await seed.close(context);
		}
		const storage = await openNodeSqliteStorage(path);
		const document = storage.document.bind(storage);
		storage.document = async (...args) => {
			const stored = await document(...args);
			if (stored?.record.kind === State.definition.kind) {
				reading.resolve();
				await released.promise;
			}
			return stored;
		};
		const Task = defineTask<null, { phase: "watch" }, null>({
			name: "shutdown-watch",
			version: 1,
			initial: () => ({ phase: "watch" }),
			phases: {
				async watch(_record, runtime) {
					started.resolve(runtime.signal);
					try {
						// A caller may open a watch with a context independent of the invocation's signal.
						await runtime.watchDoc(State, context);
						finished.resolve({ kind: "returned" });
					} catch (error) {
						finished.resolve({ kind: "rejected", error });
					}
				},
			},
			abort: (_record, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
		});
		const registry = createRegistry();
		registry.install({ name: "watcher", tasks: [Task] });
		const runtime = await Runtime.open(storage, { models: createModels(), registry }, context);
		let closing: Promise<void> | undefined;
		try {
			const conversation = await runtime.root(context);
			const id = await conversation.commit(
				(tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }),
				context,
			);
			runtime.resume();
			const signal = await started.promise;
			await reading.promise;
			closing = runtime.close(context);
			await expect.poll(() => signal.aborted).toBe(true);
			released.resolve();
			expect(await finished.promise).toMatchObject({
				kind: "rejected",
				error: new Error("Session is closed"),
			});
			await closing;
			expect(await runtime.closed).toEqual({ kind: "closed" });
			await expect(storage.task(id, context)).rejects.toThrow("SqliteStorage is closed");
			const reopenedStorage = await openNodeSqliteStorage(path);
			const reopened = createSession(reopenedStorage);
			try {
				expect(await reopened.snapshot(State, context)).toEqual({ count: 7 });
				expect(await reopenedStorage.task(id, context)).toMatchObject({
					state: { status: "pending", checkpoint: { phase: "watch" } },
				});
			} finally {
				await reopened.close(context);
			}
		} finally {
			released.resolve();
			await (closing ?? runtime.close(context));
		}
	} finally {
		released.resolve();
		await rm(directory, { recursive: true, force: true });
	}
});
