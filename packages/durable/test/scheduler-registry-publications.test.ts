import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { defineTask, MemoryStorage } from "../src/index.ts";
import { resolveSettings } from "../src/agents/settings.ts";
import { hostTimers } from "../src/tasks/timers.ts";
import { agent, Definitions, root, ScheduledSession } from "./scheduler-support.ts";

test.each(["reservation", "progress"] as const)(
	"a registry publication during %s snapshot selection wakes the parked task",
	async (stage) => {
		let parked = 0;
		let snapshotsUntilPublication = 0;
		let publishOnSnapshot = false;
		let published = false;
		const task = defineTask<null, { phase: "prepare" | "park" }, number>({
			name: "snapshot-publication",
			version: 1,
			initial: () => ({ phase: stage === "progress" ? "prepare" : "park" }),
			phases: {
				async prepare(_record, runtime, ctx) {
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "park" } }), ctx);
					publishOnSnapshot = true;
				},
				async park(_record, runtime, ctx) {
					parked++;
					if (parked === 1) await runtime.sleepUntil(10_000, { phase: "park" }, ctx);
					else
						await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: parked } }), ctx);
				},
			},
			async abort() {},
		});
		const storage = new MemoryStorage();
		const session = new ScheduledSession(storage, () => 1_000);
		const registry = new Definitions([task]);
		const snapshot = registry.snapshot.bind(registry);
		registry.snapshot = () => {
			const selected = snapshot();
			if (publishOnSnapshot || (snapshotsUntilPublication > 0 && --snapshotsUntilPublication === 0)) {
				publishOnSnapshot = false;
				published = true;
				registry.replace([task]);
			}
			return selected;
		};
		const models = createModels();
		const reports: unknown[] = [];
		const scheduler = session.attach({
			registry,
			models: () => models,
			agent: async () => agent,
			settings: () => resolveSettings({}),
			env: async () => undefined,
			now: () => 1_000,
			onWake: () => {},
			timers: hostTimers(undefined, (error) => reports.push(error)),
			report: (error) => reports.push(error),
			limitsRestarts: () => false,
			keepsAbandoned: () => false,
			gated: (record) => record.kind === task.definition.name,
			settleOutcome: async () => {},
			withdrawInputs: async () => {},
			conversation: async () => undefined,
			context,
		});
		try {
			await scheduler.open(context);
			const conversationId = await root(session);
			const id = await session.commit(
				(tx) => tx.createTask(task, null, { conversationId, ownership: { kind: "conversation" } }),
				context,
			);
			await new Promise<void>((resolve) => setImmediate(resolve));
			// The wake query reads first; reservation then selects the snapshot that publishes.
			snapshotsUntilPublication = stage === "reservation" ? 2 : 0;
			scheduler.resume();
			await vi.waitFor(() => expect(parked).toBe(2));
			expect(published).toBe(true);
			expect((await scheduler.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: 2 });
			expect(reports).toEqual([]);
		} finally {
			await session.close(context);
		}
	},
);
