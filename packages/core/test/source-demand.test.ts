import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { Batch } from "../src/state/batch.ts";
import { FramedSource } from "../src/state/framed.ts";
import { Derive } from "../src/state/derive.ts";
import { opAt, applyImmutable, type Op } from "../src/json-changes/index.ts";
import { Source, notReady, type WatchStart } from "../src/state/watchable.ts";
import { ObjectsError } from "../src/data/index.ts";

class Feed extends FramedSource {
	put(value: number) {
		this.batch.within(() => this.set(value), context);
	}
	clear() {
		this.vacate();
	}
	failed(error: Error) {
		this.batch.within(() => this.failWith(error), context);
	}
	patch(value: number, ops: readonly Op[]) {
		this.update(value, ops);
	}
	endFeed(error: Error) {
		this.end(error);
	}
}

test("source readiness distinguishes loading, failed and ready reads", async () => {
	const batch = new Batch(() => {}, undefined),
		failure = new Error("unavailable");
	const feed = new Feed(batch, { label: "readiness", report() {} });
	expect(() => feed.openWatch(context)).toThrow(expect.objectContaining({ code: "not_ready" }));
	expect(notReady(feed.unreadable())).toBe(true);
	expect(notReady(failure)).toBe(false);
	expect(notReady(new ObjectsError({ code: "unavailable", message: "unavailable" }))).toBe(false);
	expect(notReady({ code: "not_ready" })).toBe(false);
	feed.failed(failure);
	expect(notReady(feed.unreadable())).toBe(false);
	feed.put(1);
	expect(feed.unreadable()).toBeUndefined();
	expect(batch.difference(undefined, 1)).toEqual([["r", 1]]);
	class FailedSource extends Source {
		get value(): never {
			throw failure;
		}
		deliver() {}
	}
	const bad = new FailedSource(batch);
	expect(bad.start()).toEqual({ kind: "failed", error: failure, last: undefined });
	const derive = new Derive([bad], () => 1, batch);
	derive.follow();
	derive.attach(
		() => bad,
		() => {},
	);
	expect(derive.sources).toEqual([bad]);
	expect(derive.start()).toEqual({ kind: "failed", error: failure, last: undefined });
	derive.unfollow();
	derive.detach(failure);
	feed.arm({
		resume() {
			throw new Error("ended source resumed");
		},
		pause() {
			throw new Error("ended source paused");
		},
	});
	feed.endFeed(failure);
	await new Promise<void>((resolve) => queueMicrotask(resolve));
});

test.each([false, true])("an ended first-value wait releases subscriptions: afterDelivery=%s", async (after) => {
	const failure = new Error("source ended"),
		batch = new Batch(() => {}, undefined);
	class Pending extends Source {
		closed = false;
		get value(): never {
			throw failure;
		}
		override start(): WatchStart {
			return this.closed ? super.start() : { kind: "none" };
		}
		deliver() {}
		finish() {
			this.closed = true;
			if (after) this.endWatchesAfterDelivery();
			else this.endWatches();
		}
	}
	const source = new Pending(batch),
		waiting = source.watch(context);
	source.finish();
	await expect(waiting).rejects.toBe(failure);
	expect(source.followers).toBe(0);
});

test("a source can provide its first value synchronously when followed", async () => {
	const batch = new Batch(() => {}, undefined);
	class Eager extends Source {
		value = 0;
		override start(): WatchStart {
			return this.value ? { kind: "value", value: this.value } : { kind: "none" };
		}
		protected override followed() {
			this.value = 3;
		}
		deliver() {}
	}
	const source = new Eager(batch),
		watch = await source.watch(context);
	expect(watch.value).toBe(3);
	await watch.stop();
});

test("explicit operations accumulate within a frame, and failure episodes recover with replacement", () => {
	const batch = new Batch(() => {}, undefined);
	const feed = new Feed(batch, { label: "operations", report() {} });
	const calls: unknown[] = [];
	const subscriber = {
		advance(call: unknown) {
			calls.push(call);
		},
		end() {},
		endAfterDelivery() {},
	};
	feed.put(1);
	feed.subscribe(subscriber);
	const derive = new Derive([feed], ([value]) => Number(value), batch);
	derive.attach(
		() => feed,
		() => {},
	);
	expect(derive.value).toBe(1);
	feed.subscribe(subscriber);
	expect(feed.followers).toBe(1);
	batch.within(() => {
		feed.patch(2, [["r", 2]]);
		feed.patch(3, [["r", 3]]);
	}, context);
	expect(calls.pop()).toEqual({
		kind: "value",
		value: 3,
		ops: [
			["r", 2],
			["r", 3],
		],
		retired: false,
	});
	expect(derive.value).toBe(3);
	const error = new Error("read failed");
	feed.failed(error);
	feed.failed(new Error("still failed"));
	expect(calls).toEqual([{ kind: "failed", error }]);
	feed.put(4);
	expect(calls.at(-1)).toEqual({ kind: "value", value: 4, ops: [["r", 4]], retired: false });
	batch.within(() => {
		feed.put(5);
		feed.patch(6, [["r", 6]]);
	}, context);
	expect(calls.at(-1)).toEqual({ kind: "value", value: 6, ops: [["r", 6]], retired: false });
	feed.unsubscribe(subscriber);
	feed.unsubscribe(subscriber);
	expect(feed.followers).toBe(0);
	feed.patch(7, [["r", 7]]);
	expect(feed.value).toBe(7);
	feed.endFeed(error);
	feed.clear();
	feed.patch(8, [["r", 8]]);
	expect(feed.start()).toEqual({ kind: "failed", error, last: undefined });
});

test("cancelling a watch waiting for its first value releases demand", async () => {
	const batch = new Batch(() => {}, undefined),
		controller = new AbortController();
	const feed = new Feed(batch, { label: "cancelled demand", report() {} });
	const reason = new Error("caller cancelled");
	feed.arm({
		resume() {},
		pause() {
			feed.clear();
		},
	});
	const waiting = feed.watch({ ...context, abortSignal: controller.signal });
	controller.abort(reason);
	await expect(waiting).rejects.toBe(reason);
	expect(feed.followers).toBe(0);
});

test("following a derive starts a valueless source and releasing it pauses the source", async () => {
	const batch = new Batch(() => {}, undefined);
	const feed = new Feed(batch, { label: "demand", report() {} });
	const derived = new Derive([feed], ([n]) => Number(n) * 2, batch);
	derived.attach(
		(source) => {
			if (source !== feed) throw new Error("Unexpected source");
			return feed;
		},
		() => {},
	);
	let resumed = 0,
		paused = 0;
	feed.arm({
		resume() {
			resumed++;
			feed.put(3);
		},
		pause() {
			paused++;
			feed.clear();
		},
	});
	expect(feed.start()).toEqual({ kind: "none" });
	expect(derived.start().kind).toBe("none");
	const watch = await derived.watch(context);
	watch.start(async () => {});
	expect(watch.value).toBe(6);
	expect([feed.followers, derived.followers, resumed]).toEqual([1, 1, 1]);
	await watch.stop();
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect([feed.followers, derived.followers, paused]).toEqual([0, 0, 1]);
	expect(feed.start()).toEqual({ kind: "none" });
});

test("a waiting first watch receives its source failure and releases its temporary follow", async () => {
	const batch = new Batch(() => {}, undefined),
		failure = new Error("Source refused its first value");
	const feed = new Feed(batch, { label: "failed demand", report() {} });
	feed.arm({
		resume() {
			feed.failed(failure);
		},
		pause() {
			feed.clear();
		},
	});
	await expect(feed.watch(context)).rejects.toBe(failure);
	expect(feed.followers).toBe(0);
});

test("operation rebasing preserves each operation's result without changing its inputs", () => {
	const value = { label: "abc", items: [0, 1, 2], gone: true };
	const operations: Op[] = [
		["r", { answer: 42 }],
		["s", ["label"], "new"],
		["d", ["gone"]],
		["a", ["label"], "d"],
		["t", ["label"], 1],
		["p", ["items"], 0, 1, [9]],
		["m", ["items"], [2, 0, 1]],
	];
	const before = structuredClone(operations);
	for (const op of operations)
		expect(applyImmutable({ nested: value }, [opAt(["nested"], op)])).toEqual({ nested: applyImmutable(value, [op]) });
	expect(operations).toEqual(before);
});
