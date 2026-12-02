import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@ark/core/context";
import type { WatchCall, WatchEnd } from "@ark/core/watch";
import { afterEach, expect, test, vi } from "vitest";
import { createSession, defineDoc, defineTask, MemoryStorage } from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { closeSchedulers, open, root } from "./scheduler-support.ts";

const Counter = defineDoc({
	kind: "observation-counter",
	version: 1,
	scope: "session",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});
afterEach(closeSchedulers);

for (const method of ["watch", "observe"] as const) {
	test(`${method} registration can coincide with session close without retaining its document pin`, async () => {
		class Session extends SessionImpl {
			closing: Promise<void> | undefined;
			override subscribeClose(listener: () => void): () => void {
				const off = super.subscribeClose(listener);
				this.closing = this.close(context);
				return off;
			}
		}
		const session = new Session(new MemoryStorage());
		const listener = { advance: vi.fn(), end: vi.fn() };
		try {
			await session.commit((tx) => tx.doc(Counter), context);
			if (method === "watch") {
				const watch = await session.watchDoc(Counter, context);
				if (!watch) throw new Error("Expected the attached document watch");
				expect(await watch.closed).toEqual({ kind: "ended" });
			} else {
				const observation = await session.observeDoc(Counter, listener, context);
				if (!observation) throw new Error("Expected the attached document observation");
				observation.detach();
				expect(listener.end).toHaveBeenCalledExactlyOnceWith({
					kind: "failed",
					error: expect.objectContaining({ message: "session closed" }),
				});
			}
			expect(session.closing).toBeDefined();
			await session.closing;
			expect(session.documentCacheSizes.attached).toBe(0);
			expect(listener.advance).not.toHaveBeenCalled();
			await expect(session.commit((tx) => tx.doc(Counter), context)).rejects.toThrow("Session is closed");
		} finally {
			await session.close(context);
		}
	});
}

for (const method of ["watch", "observe"] as const) {
	test.each([
		{ name: "Error", failure: new Error("Caller left during attachment") },
		{ name: "text", failure: "Caller left during attachment" },
	])(
		`${method} cancellation after registration with a $name reason discards the attachment before returning`,
		async ({ failure }) => {
			const controller = new AbortController();
			class Session extends SessionImpl {
				override subscribeClose(listener: () => void): () => void {
					const detach = super.subscribeClose(listener);
					controller.abort(failure);
					return detach;
				}
			}
			const session = new Session(new MemoryStorage()),
				listener = { advance: vi.fn(), end: vi.fn() };
			try {
				await session.commit((tx) => tx.doc(Counter), context);
				const invocation = withAbortSignal(controller.signal, context);
				const attached =
					method === "watch"
						? session.watchDoc(Counter, invocation)
						: session.observeDoc(Counter, listener, invocation);
				if (failure instanceof Error) await expect(attached).rejects.toBe(failure);
				else await expect(attached).rejects.toMatchObject({ name: "AbortError" });
				expect(session.documentCacheSizes.attached).toBe(0);
				await session.commit(async (tx) => {
					(await tx.doc(Counter)).count = 5;
				}, context);
				expect(await session.snapshot(Counter, context)).toEqual({ count: 5 });
				expect(listener.advance).not.toHaveBeenCalled();
				expect(listener.end).not.toHaveBeenCalled();
			} finally {
				await session.close(context);
			}
		},
	);

	test.each(["before-admission", "queued", "loading"] as const)(
		`${method} attachment cancelled %s leaves no observer behind`,
		async (stage) => {
			const entered = Promise.withResolvers<void>(),
				release = Promise.withResolvers<void>();
			class Storage extends MemoryStorage {
				hold = false;
				override async document(...args: Parameters<MemoryStorage["document"]>) {
					const value = await super.document(...args);
					if (this.hold) {
						entered.resolve();
						await release.promise;
					}
					return value;
				}
			}
			const storage = new Storage(),
				session = new SessionImpl(storage);
			const controller = new AbortController(),
				failure = new Error("Document caller cancelled");
			const listener = { advance: vi.fn(), end: vi.fn() };
			let blocker: Promise<void> | undefined;
			try {
				await session.commit((tx) => tx.doc(Counter), context);
				await session.unloadDocuments();
				if (stage === "before-admission") controller.abort(failure);
				if (stage === "queued") {
					blocker = session.commit(async () => {
						entered.resolve();
						await release.promise;
					}, context);
					await entered.promise;
				}
				storage.hold = stage === "loading";
				const invocation = withAbortSignal(controller.signal, context);
				const attached =
					method === "watch"
						? session.watchDoc(Counter, invocation)
						: session.observeDoc(Counter, listener, invocation);
				const rejected = expect(attached).rejects.toBe(failure);
				if (stage === "loading") await entered.promise;
				controller.abort(failure);
				release.resolve();
				await rejected;
				await blocker;
				storage.hold = false;
				await session.commit(async (tx) => {
					(await tx.doc(Counter)).count = 4;
				}, context);
				expect(await session.snapshot(Counter, context)).toEqual({ count: 4 });
				expect(session.documentCacheSizes.attached).toBe(0);
				expect(listener.advance).not.toHaveBeenCalled();
				expect(listener.end).not.toHaveBeenCalled();
			} finally {
				release.resolve();
				await blocker;
				await session.close(context);
			}
		},
	);
}

test("a live document watch releases its pin when its captured caller signal aborts", async () => {
	const session = new SessionImpl(new MemoryStorage()),
		controller = new AbortController();
	try {
		await session.commit((tx) => tx.doc(Counter), context);
		const watch = (await session.watchDoc(Counter, withAbortSignal(controller.signal, context)))!;
		const listener = vi.fn(async () => {});
		watch.start(listener);
		controller.abort();
		expect(await watch.closed).toEqual({ kind: "aborted" });
		expect(session.documentCacheSizes.attached).toBe(0);
		await session.commit(async (tx) => {
			(await tx.doc(Counter)).count++;
		}, context);
		expect(listener).not.toHaveBeenCalled();
	} finally {
		await session.close(context);
	}
});

test("observers follow retirement and a new incarnation at the same address", async () => {
	const session = createSession(new MemoryStorage());
	const seen: WatchCall<Readonly<{ count: number }>>[] = [],
		ends: WatchEnd[] = [];
	try {
		await session.commit(async (tx) => {
			(await tx.doc(Counter)).count = 7;
		}, context);
		const observation = (await session.observeDoc(
			Counter,
			{ advance: (call) => seen.push(call), end: (end) => ends.push(end) },
			context,
		))!;
		await session.commit((tx) => tx.retireDoc(Counter), context);
		expect(await session.snapshot(Counter, context)).toBeUndefined();
		await session.commit(async (tx) => {
			(await tx.doc(Counter)).count = 2;
		}, context);
		expect(seen).toEqual([
			{ kind: "value", value: { count: 7 }, ops: [], retired: true },
			{ kind: "value", value: { count: 2 }, ops: [["r", { count: 2 }]], retired: false },
		]);
		expect(observation.value).toEqual({ count: 7 });
		observation.detach();
		observation.detach();
		await session.commit(async (tx) => {
			(await tx.doc(Counter)).count = 3;
		}, context);
		expect(seen).toHaveLength(2);
		expect(ends).toEqual([]);
	} finally {
		await session.close(context);
	}
});

test("detaching another document observer during publication skips its captured callback", async () => {
	const session = new SessionImpl(new MemoryStorage());
	const firstValues: number[] = [];
	const second = { advance: vi.fn(), end: vi.fn() };
	let detachSecond: (() => void) | undefined;
	try {
		await session.commit((tx) => tx.doc(Counter), context);
		const first = await session.observeDoc(
			Counter,
			{
				advance(call) {
					if (call.kind === "value") firstValues.push(call.value.count);
					detachSecond?.();
				},
				end() {},
			},
			context,
		);
		const later = await session.observeDoc(Counter, second, context);
		if (!first || !later) throw new Error("Both document observers must attach");
		detachSecond = later.detach;
		for (const count of [1, 2])
			await session.commit(async (tx) => {
				(await tx.doc(Counter)).count = count;
			}, context);
		expect(firstValues).toEqual([1, 2]);
		expect(second.advance).not.toHaveBeenCalled();
		expect(second.end).not.toHaveBeenCalled();
		first.detach();
		later.detach();
		expect(session.documentCacheSizes.attached).toBe(0);
	} finally {
		await session.close(context);
	}
});

test.each(["document", "commit"] as const)(
	"a late rejection from a detached %s observer cannot send a second terminal notification",
	async (kind) => {
		const session = createSession(new MemoryStorage());
		const pending = Promise.withResolvers<void>();
		const listener = { advance: vi.fn(() => pending.promise), end: vi.fn() };
		try {
			await session.commit((tx) => tx.doc(Counter), context);
			const observation =
				kind === "document" ? await session.observeDoc(Counter, listener, context) : session.observeCommits(listener);
			if (!observation) throw new Error("Expected a document observation");
			await session.commit(async (tx) => {
				(await tx.doc(Counter)).count = 1;
			}, context);
			expect(listener.advance).toHaveBeenCalledOnce();
			observation.detach();
			pending.reject(new Error("The previous delivery failed after detachment"));
			await new Promise<void>((resolve) => setImmediate(resolve));
			await session.commit(async (tx) => {
				(await tx.doc(Counter)).count = 2;
			}, context);
			expect(await session.snapshot(Counter, context)).toEqual({ count: 2 });
			expect(listener.advance).toHaveBeenCalledOnce();
			expect(listener.end).not.toHaveBeenCalled();
		} finally {
			await session.close(context);
		}
	},
);

test.each(["publication", "close"] as const)(
	"an earlier commit observer can detach a later observer during %s",
	async (stage) => {
		const session = createSession(new MemoryStorage());
		const later = { advance: vi.fn(), end: vi.fn() };
		let detachLater: (() => void) | undefined;
		try {
			session.observeCommits({
				advance() {
					if (stage === "publication") detachLater?.();
				},
				end() {
					if (stage === "close") detachLater?.();
				},
			});
			detachLater = session.observeCommits(later).detach;
			await session.commit(async (tx) => {
				(await tx.doc(Counter)).count = 3;
			}, context);
			expect(later.advance).toHaveBeenCalledTimes(stage === "publication" ? 0 : 1);
			await session.close(context);
			expect(later.end).not.toHaveBeenCalled();
			expect(await session.closed).toEqual({ kind: "closed" });
		} finally {
			await session.close(context);
		}
	},
);

test("a definition upgrade replaces the observed value once before incremental updates resume", async () => {
	const next = defineDoc({
		...Counter.definition,
		version: 2,
		migrate: (value) => ({ count: Number(value.count) + 10 }),
	});
	const session = createSession(new MemoryStorage()),
		seen: WatchCall<Readonly<{ count: number }>>[] = [];
	try {
		await session.commit((tx) => tx.doc(Counter), context);
		const observation = (await session.observeDoc(Counter, { advance: (call) => seen.push(call), end() {} }, context))!;
		await session.commit(async (tx) => {
			(await tx.doc(next)).count++;
		}, context);
		await session.commit(async (tx) => {
			(await tx.doc(next)).count++;
		}, context);
		expect(seen).toMatchObject([
			{ kind: "value", value: { count: 11 }, ops: [["r", { count: 11 }]], retired: false },
			{ kind: "value", value: { count: 12 }, retired: false },
		]);
		expect(seen[1]?.kind === "value" && seen[1].ops[0]?.[0]).not.toBe("r");
		observation.detach();
	} finally {
		await session.close(context);
	}
});

test("task completion retires document observations and drains the watch before ending", async () => {
	const Progress = defineDoc({
		kind: "owned-progress",
		version: 1,
		scope: "task",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	const task = defineTask<null, { phase: "run" }, null>({
		name: "observed-owner",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_record, runtime, ctx) {
				await runtime.commit(async (tx) => {
					(await tx.doc(Progress, runtime.taskId)).count = 1;
				}, ctx);
				entered.resolve();
				await release.promise;
				await runtime.commit(async (tx) => {
					(await tx.doc(Progress, runtime.taskId)).count = 2;
					return { status: "terminal", outcome: { status: "completed", result: null } };
				}, ctx);
			},
		},
		async abort() {},
	});
	const { session, scheduler } = await open([task]),
		conversationId = await root(session);
	const id = await session.commit(
		(tx) => tx.createTask(task, null, { conversationId, ownership: { kind: "conversation" } }),
		context,
	);
	try {
		scheduler.resume();
		await entered.promise;
		const watch = (await session.watchDoc(Progress, id, context))!;
		const seen: WatchCall<Readonly<{ count: number }>>[] = [],
			observed: WatchCall<Readonly<{ count: number }>>[] = [],
			ends: WatchEnd[] = [];
		watch.start(async (call) => {
			seen.push(call);
		});
		await session.observeDoc(
			Progress,
			id,
			{ advance: (call) => observed.push(call), end: (end) => ends.push(end) },
			context,
		);
		release.resolve();
		expect((await scheduler.waitForTask(id, context)).state).toEqual({
			status: "terminal",
			outcome: { status: "completed", result: null },
		});
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(await session.snapshot(Progress, id, context)).toBeUndefined();
		expect(seen).toMatchObject([{ kind: "value", value: { count: 1 }, retired: true }]);
		expect(observed).toMatchObject([{ kind: "value", value: { count: 1 }, retired: true }]);
		expect(ends).toEqual([{ kind: "ended" }]);
		expect(session.documentCacheSizes.attached).toBe(0);
	} finally {
		release.resolve();
	}
});
