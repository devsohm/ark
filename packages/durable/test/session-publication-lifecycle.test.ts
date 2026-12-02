import { expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { defineDoc, MemoryStorage, type ConversationId, type SetTimer } from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";

test("empty history queries wait for a newly created conversation to be stored", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let id: ConversationId | undefined;
	class Storage extends MemoryStorage {
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			entered.resolve();
			await release.promise;
			return super.commit(...args);
		}
	}
	const session = new SessionImpl(new Storage());
	const pending = session.commit(async (tx) => {
		id = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
	}, context);
	try {
		await entered.promise;
		await new Promise<void>((resolve) => setImmediate(resolve));
		if (id === undefined) throw new Error("Conversation was not allocated");
		let completed = 0;
		const latest = session.latestEntryId(id, context).then((value) => {
				completed++;
				return value;
			}),
			marker = session.latestHeadMarker(id, undefined, context).then((value) => {
				completed++;
				return value;
			});
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(completed).toBe(0);
		release.resolve();
		await pending;
		expect(await latest).toBeUndefined();
		expect(await marker).toBeUndefined();
		expect(completed).toBe(2);
	} finally {
		release.resolve();
		await pending;
		await session.close(context);
	}
});

test("an attached document ignores a retirement of an intermediate replacement", async () => {
	const State = defineDoc({
		kind: "intermediate-observed-document",
		version: 1,
		scope: "session",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const session = new SessionImpl(new MemoryStorage()),
		listener = { advance: vi.fn(), end: vi.fn() };
	try {
		await session.commit(async (tx) => {
			(await tx.doc(State)).count = 1;
		}, context);
		const attached = await session.observeDoc(State, listener, context);
		if (!attached) throw new Error("Missing observation");
		try {
			await session.commit(async (tx) => {
				await tx.retireDoc(State);
				(await tx.doc(State)).count = 2;
				await tx.retireDoc(State);
				(await tx.doc(State)).count = 3;
			}, context);
			expect(await session.snapshot(State, context)).toEqual({ count: 3 });
			expect(listener.advance.mock.calls.map(([call]) => ({ value: call.value, retired: call.retired }))).toEqual([
				{ value: { count: 1 }, retired: true },
				{ value: { count: 3 }, retired: false },
			]);
			expect(listener.end).not.toHaveBeenCalled();
		} finally {
			attached.detach();
		}
	} finally {
		await session.close(context);
	}
});

test("unloading a failed session releases its cache without making it writable again", async () => {
	const failure = new Error("Storage rejected the update"),
		State = defineDoc({
			kind: "failed-cache-cleanup",
			version: 1,
			scope: "session",
			initial: () => ({ count: 0 }),
			checkpointWhen: () => false,
		});
	class Storage extends MemoryStorage {
		fail = false;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			if (this.fail) throw failure;
			return super.commit(...args);
		}
	}
	const storage = new Storage(),
		session = new SessionImpl(storage);
	session.failed.catch(() => {});
	try {
		await session.commit((tx) => tx.doc(State), context);
		expect(session.documentCacheSizes.cached).toBe(1);
		storage.fail = true;
		await expect(
			session.commit(async (tx) => {
				(await tx.doc(State)).count = 1;
			}, context),
		).rejects.toThrow();
		await session.unloadDocuments();
		expect(session.documentCacheSizes.cached).toBe(0);
		await expect(session.snapshot(State, context)).rejects.toThrow();
		expect(session.failure?.error).toBe(failure);
	} finally {
		await session.close(context).catch(() => {});
	}
});

test("an expired idle document remains cached while its update is waiting for storage", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	class Storage extends MemoryStorage {
		armed = false;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			if (this.armed) {
				this.armed = false;
				entered.resolve();
				await release.promise;
			}
			return super.commit(...args);
		}
	}
	const State = defineDoc({
		kind: "busy-cache-retention",
		version: 1,
		scope: "session",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const storage = new Storage(),
		timers: { callback: () => void; cancelled: boolean }[] = [];
	let now = 0;
	const setTimer: SetTimer = (callback) => {
		const timer = { callback, cancelled: false };
		timers.push(timer);
		return () => {
			timer.cancelled = true;
		};
	};
	const session = new SessionImpl(
		storage,
		() => now,
		() => 100,
		setTimer,
	);
	let pending: Promise<unknown> | undefined;
	try {
		await session.commit((tx) => tx.doc(State), context);
		storage.armed = true;
		pending = session.commit(async (tx) => {
			(await tx.doc(State)).count = 9;
		}, context);
		await entered.promise;
		now = 1000;
		const timer = timers.find((timer) => !timer.cancelled);
		if (!timer) throw new Error("Missing cache expiry timer");
		timer.callback();
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(session.documentCacheSizes.cached).toBe(1);
		expect(session.lineSizes.unpublished).toBeGreaterThan(0);
		release.resolve();
		await pending;
		expect(await session.snapshot(State, context)).toEqual({ count: 9 });
	} finally {
		release.resolve();
		await pending;
		await session.close(context);
	}
});

test("a timer cancellation failure during stored-document adoption fails the session after the new document has been stored", async () => {
	const failure = new Error("Cancellation failed during adoption");
	let retention = 1000,
		throwOnCancel = false,
		cancellations = 0;
	class Storage extends MemoryStorage {
		armed = false;
		stored: unknown;
		publishing(publish: () => void) {
			if (this.armed) {
				this.armed = false;
				retention = 1;
				throwOnCancel = true;
			}
			publish();
		}
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			const result = await super.commit(...args);
			for (const write of args[0].flat())
				if (write.type === "document.create" && write.record.kind === "adoption-new-document")
					this.stored = (await this.document(write.record.id, "current", context))?.value;
			return result;
		}
	}
	const first = defineDoc({
			kind: "adoption-old-timer",
			scope: "session",
			version: 1,
			initial: () => ({ count: 0 }),
			checkpointWhen: () => false,
		}),
		second = defineDoc({
			kind: "adoption-new-document",
			scope: "session",
			version: 1,
			initial: () => ({ count: 0 }),
			checkpointWhen: () => false,
		});
	const setTimer: SetTimer = () => () => {
		if (throwOnCancel) {
			throwOnCancel = false;
			cancellations++;
			throw failure;
		}
	};
	const storage = new Storage(),
		session = new SessionImpl(
			storage,
			() => 0,
			() => retention,
			setTimer,
		);
	try {
		await session.commit((tx) => tx.doc(first), context);
		storage.armed = true;
		await expect(
			session.commit(async (tx) => {
				(await tx.doc(second)).count = 8;
			}, context),
		).rejects.toThrow();
		expect(cancellations).toBe(1);
		expect(session.failure?.error).toBe(failure);
		expect(storage.stored).toEqual({ count: 8 });
		expect(await session.closed).toMatchObject({ kind: "failed" });
	} finally {
		await session.close(context).catch(() => {});
	}
});
