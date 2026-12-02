import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { Type } from "typebox";
import { expect, test, vi } from "vitest";
import {
	createRegistry,
	defineExtension,
	defineSignal,
	defineTask,
	Runtime,
	type SignalState,
	type WakeReason,
} from "../src/index.ts";
import { openNodeJsonlStorage } from "../src/storage/jsonl/node.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

const Reply = defineSignal({ name: "recovered-reply", version: 1, schema: Type.String() });
const task = defineTask<
	null,
	{ phase: "park" | "read" },
	{ wake: WakeReason | null; signal: SignalState<string> | null }
>({
	name: "read-recovered-reply",
	version: 1,
	initial: () => ({ phase: "park" }),
	phases: {
		park: (_record, runtime, invocation) =>
			runtime.commit(
				() => ({ status: "sleeping", checkpoint: { phase: "read" }, until: 100, signals: [Reply.key("answer")] }),
				invocation,
			),
		async read(record, runtime, invocation) {
			const signal = await runtime.readSignal(Reply, "answer", invocation);
			await runtime.commit(
				() => ({
					status: "terminal",
					outcome: { status: "completed", result: { wake: record.state.wake ?? null, signal: signal ?? null } },
				}),
				invocation,
			);
		},
	},
	abort: (_record, runtime, invocation) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), invocation),
});

for (const backend of ["sqlite", "jsonl"] as const)
	for (const late of [false, true])
		test(`${backend} retains a ${late ? "closed" : "delivered"} signal key through retries, a deadline and reopen`, async () => {
			const directory = await mkdtemp(join(tmpdir(), "ark-signal-retry-")),
				registry = createRegistry();
			const extension = defineExtension({ name: "reply-handler", tasks: [task] });
			registry.install(extension);
			let now = 0;
			const open = async () =>
				Runtime.open(
					backend === "sqlite"
						? await openNodeSqliteStorage(join(directory, "session.db"))
						: await openNodeJsonlStorage(join(directory, "session"), context),
					{ models: createModels(), registry, now: () => now, onWake() {} },
					context,
				);
			let runtime = await open();
			try {
				const root = await runtime.root(context),
					id = await root.commit((tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
				runtime.resume();
				await vi.waitFor(async () => expect((await runtime.getTask(id, context))?.state.status).toBe("sleeping"));
				registry.uninstall(extension);
				now = late ? 100 : 0;
				expect(await runtime.signal(id, Reply, "answer", "first", context)).toBe(late ? "closed" : "delivered");
				now = 100;
				const stored = await runtime.getTask(id, context);
				expect(stored?.state.status).toBe("sleeping");
				expect(await runtime.signal(id, Reply, "answer", "retry", context)).toBe(late ? "closed" : "duplicate");
				expect(await runtime.getTask(id, context)).toEqual(stored);
				await runtime.close(context);
				runtime = await open();
				const recovered = await runtime.getTask(id, context);
				expect(recovered?.state.status).toBe("sleeping");
				expect(await runtime.signal(id, Reply, "answer", "after restart", context)).toBe(late ? "closed" : "duplicate");
				expect(await runtime.getTask(id, context)).toEqual(recovered);
				registry.install(extension);
				runtime.resume();
				expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({
					status: "completed",
					result: {
						wake: late ? { reason: "expired" } : { reason: "signal", signal: Reply.name, key: "answer" },
						signal: late ? { kind: "expired" } : { kind: "value", value: "first" },
					},
				});
			} finally {
				try {
					await runtime.close(context);
				} finally {
					await rm(directory, { recursive: true, force: true });
				}
			}
		});
