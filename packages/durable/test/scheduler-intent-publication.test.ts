import { expect, test, vi, afterEach } from "vitest";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { defineTask, MemoryStorage, type StorageWrite, type TaskId } from "../src/index.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";
afterEach(closeSchedulers);

test.each(["phase-return", "pending-child"] as const)(
	"a %s waits for the owner's unpublished cancellation before deciding what to run",
	async (mode) => {
		const childStored = Promise.withResolvers<void>(),
			abortStored = Promise.withResolvers<void>(),
			childEntered = Promise.withResolvers<void>(),
			childReturn = Promise.withResolvers<void>(),
			stay = Promise.withResolvers<void>();
		let heldChild: (() => void) | undefined,
			heldAbort: (() => void) | undefined,
			childHeld = false,
			abortHeld = false,
			childRuns = 0,
			childAborts = 0,
			childId: TaskId | undefined;
		class Storage extends MemoryStorage {
			last: readonly StorageWrite[] = [];
			override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
				this.last = args[0].flat();
				return super.commit(...args);
			}
			publishing(publish: () => void): void {
				if (
					mode === "pending-child" &&
					!childHeld &&
					this.last.some(
						(write) =>
							write.type === "task" && write.value.kind === "intent-child" && write.value.state.status === "pending",
					)
				) {
					childHeld = true;
					heldChild = publish;
					childStored.resolve();
				} else if (
					!abortHeld &&
					this.last.some(
						(write) => write.type === "task" && write.value.kind === "intent-parent" && write.value.abortRequested,
					)
				) {
					abortHeld = true;
					heldAbort = publish;
					abortStored.resolve();
				} else publish();
			}
		}
		const Child = defineTask<null, { phase: "run" }, null>({
			name: "intent-child",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run() {
					childRuns++;
					childEntered.resolve();
					await childReturn.promise;
				},
			},
			async abort(_record, runtime, ctx) {
				childAborts++;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const Parent = defineTask<null, { phase: "run" }, null>({
			name: "intent-parent",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				async run(record, runtime, ctx) {
					await runtime.commit(async (tx) => {
						childId = await tx.createTask(Child, null, { ownership: { kind: "task", taskId: record.id } });
					}, ctx);
					await awaitWithContext(stay.promise, ctx);
				},
			},
			async abort(_record, runtime, ctx) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const storage = new Storage(),
			app = await open([Parent, Child], { storage }),
			conversationId = await root(app.session);
		const parent = await app.session.commit(
			(tx) => tx.createTask(Parent, null, { conversationId, ownership: { kind: "conversation" } }),
			context,
		);
		let stopping: Promise<unknown> | undefined;
		try {
			app.scheduler.resume();
			if (mode === "pending-child") await childStored.promise;
			else await childEntered.promise;
			stopping = app.scheduler.abort(parent, context);
			stopping.catch(() => {});
			if (mode === "pending-child") {
				await new Promise<void>((resolve) => setImmediate(resolve));
				heldChild?.();
				heldChild = undefined;
			}
			await abortStored.promise;
			childReturn.resolve();
			await new Promise<void>((resolve) => setImmediate(resolve));
			heldAbort?.();
			heldAbort = undefined;
			await stopping;
			expect((await app.scheduler.waitForTask(parent, context)).state.outcome.status).toBe("aborted");
			if (childId === undefined) throw new Error("Parent did not persist its child");
			expect((await app.scheduler.waitForTask(childId, context)).state.outcome.status).toBe("aborted");
			expect(childRuns).toBe(mode === "phase-return" ? 1 : 0);
			expect(childAborts).toBe(1);
			expect(app.reports.filter(({ info }) => info.kind === "task_faulted")).toEqual([]);
		} finally {
			heldChild?.();
			heldAbort?.();
			childReturn.resolve();
			stay.resolve();
			await Promise.allSettled([stopping]);
		}
	},
	4000,
);

test("a completing parent's result survives ancestor cancellation while its final child publication is delayed", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		stored = Promise.withResolvers<void>(),
		stay = Promise.withResolvers<void>();
	let held: (() => void) | undefined,
		armed = false,
		parentId: TaskId | undefined,
		childId: TaskId | undefined;
	class Storage extends MemoryStorage {
		last: readonly StorageWrite[] = [];
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			this.last = args[0].flat();
			return super.commit(...args);
		}
		publishing(publish: () => void): void {
			if (
				armed &&
				this.last.some(
					(write) =>
						write.type === "task" &&
						write.value.kind === "overlay-grandchild" &&
						write.value.state.status === "terminal",
				)
			) {
				armed = false;
				held = publish;
				stored.resolve();
			} else publish();
		}
	}
	const Child = defineTask<null, { phase: "run" }, null>({
		name: "overlay-grandchild",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				entered.resolve();
				await awaitWithContext(release.promise, ctx);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		async abort(_record, runtime, ctx) {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const Parent = defineTask<null, { phase: "run" }, string>({
		name: "overlay-parent",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(record, runtime, ctx) {
				await runtime.commit(async (tx) => {
					childId = await tx.createTask(Child, null, { ownership: { kind: "task", taskId: record.id } });
				}, ctx);
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: "Parent already finished" } }),
					ctx,
				);
			},
		},
		async abort(_record, runtime, ctx) {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const Grandparent = defineTask<null, { phase: "run" }, null>({
		name: "overlay-grandparent",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(record, runtime, ctx) {
				await runtime.commit(async (tx) => {
					parentId = await tx.createTask(Parent, null, { ownership: { kind: "task", taskId: record.id } });
				}, ctx);
				await awaitWithContext(stay.promise, ctx);
			},
		},
		async abort(_record, runtime, ctx) {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
	const storage = new Storage(),
		app = await open([Grandparent, Parent, Child], { storage }),
		conversationId = await root(app.session);
	const id = await app.session.commit(
		(tx) => tx.createTask(Grandparent, null, { conversationId, ownership: { kind: "conversation" } }),
		context,
	);
	let stopping: Promise<unknown> | undefined;
	try {
		app.scheduler.resume();
		await entered.promise;
		await vi.waitFor(async () => {
			if (parentId === undefined) throw new Error("Parent missing");
			expect((await storage.task(parentId, context))?.state.status).toBe("completing");
		});
		armed = true;
		release.resolve();
		await stored.promise;
		stopping = app.scheduler.abort(id, context);
		stopping.catch(() => {});
		await new Promise<void>((resolve) => setImmediate(resolve));
		held?.();
		held = undefined;
		await stopping;
		expect((await app.scheduler.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		if (parentId === undefined || childId === undefined) throw new Error("Missing descendants");
		expect((await app.scheduler.waitForTask(parentId, context)).state.outcome).toEqual({
			status: "completed",
			result: "Parent already finished",
		});
		expect((await app.scheduler.waitForTask(childId, context)).state.outcome.status).toBe("completed");
	} finally {
		armed = false;
		held?.();
		release.resolve();
		stay.resolve();
		await Promise.allSettled([stopping]);
	}
}, 4000);
