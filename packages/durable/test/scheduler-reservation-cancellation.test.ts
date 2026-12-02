import { afterEach, expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { defineTask, MemoryStorage, type StorageWrite, type TaskId } from "../src/index.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";
afterEach(closeSchedulers);

test("a pending child does not start when its owner's cancellation becomes visible during reservation", async () => {
	const stored = Promise.withResolvers<void>();
	let parentId: TaskId | undefined,
		held: (() => void) | undefined,
		releaseOnClock = false;
	let runs = 0,
		aborts = 0;
	class Storage extends MemoryStorage {
		last: readonly StorageWrite[] = [];
		armed = true;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			this.last = args[0].flat();
			return super.commit(...args);
		}
		publishing(publish: () => void) {
			if (
				this.armed &&
				this.last.some(
					(write) =>
						write.type === "task" &&
						write.value.id === parentId &&
						write.value.abortRequested &&
						write.value.state.status !== "terminal",
				)
			) {
				this.armed = false;
				held = publish;
				stored.resolve();
			} else publish();
		}
	}
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "reservation-cancel",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime, ctx) {
				runs++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort(_task, runtime, ctx) {
			aborts++;
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const app = await open([Work], {
			storage: new Storage(),
			now: () => {
				if (releaseOnClock) {
					releaseOnClock = false;
					const publish = held;
					held = undefined;
					publish?.();
				}
				return 1000;
			},
		}),
		conversation = await root(app.session);
	const ids = await app.session.commit(async (tx) => {
		const parent = await tx.createTask(Work, null, {
			conversationId: conversation,
			ownership: { kind: "conversation" },
		});
		const child = await tx.createTask(Work, null, {
			conversationId: conversation,
			ownership: { kind: "task", taskId: parent },
		});
		return { parent, child };
	}, context);
	parentId = ids.parent;
	const stopping = app.scheduler.abort(ids.parent, context);
	stopping.catch(() => {});
	try {
		await stored.promise;
		app.scheduler.resume();
		releaseOnClock = true;
		await stopping;
		expect((await app.scheduler.waitForTask(ids.child, context)).state.outcome.status).toBe("aborted");
		expect((await app.scheduler.waitForTask(ids.parent, context)).state.outcome.status).toBe("aborted");
		expect(runs).toBe(0);
		expect(aborts).toBe(2);
		expect(app.reports).toEqual([]);
	} finally {
		releaseOnClock = false;
		held?.();
		held = undefined;
	}
});
