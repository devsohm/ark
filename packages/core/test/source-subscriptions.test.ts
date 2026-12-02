import type { JsonValue } from "../src/json.ts";
import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { Batch } from "../src/state/batch.ts";
import { Source, type Subscriber } from "../src/state/watchable.ts";

class ValueSource extends Source {
	value = 1;
	deliver() {
		this.publish(this.value, [["r", this.value]], false, context);
	}
	update(value: number) {
		this.value = value;
		this.changed();
	}
	retire() {
		this.retiredInBatch();
	}
	settle() {
		this.endWatchesAfterDelivery();
	}
	close() {
		this.endWatches();
	}
}

test("source subscribers receive committed values and can detach before or after delivery", () => {
	const batch = new Batch((error) => {
			throw error.error;
		}, undefined),
		source = new ValueSource(batch);
	const values: unknown[] = [],
		ends: unknown[] = [];
	const subscriber: Subscriber = {
		advance(call) {
			values.push(call);
		},
		end(value) {
			ends.push(value);
		},
		endAfterDelivery() {
			ends.push("after");
		},
	};
	source.unsubscribe(subscriber);
	source.settle();
	source.subscribe(subscriber);
	expect(source.watched).toBe(true);
	batch.within(() => source.update(2), context);
	expect(values).toMatchObject([{ kind: "value", value: 2 }]);
	source.unsubscribe(subscriber);
	expect(source.watched).toBe(false);
	source.subscribe(subscriber);
	source.settle();
	source.settle();
	expect(ends).toEqual(["after"]);
	source.subscribe(subscriber);
	source.close();
	source.close();
	expect(ends).toEqual(["after", { kind: "ended" }]);
});

test("source retirement reaches dependent nodes while inactive sources need no subscriber set", () => {
	const batch = new Batch(() => {}, undefined),
		source = new ValueSource(batch);
	const invalidated: unknown[] = [],
		retired: unknown[] = [];
	source.close();
	source.settle();
	const dependent = {
		invalidate() {
			invalidated.push(true);
		},
		sourceRetired(visited: Set<unknown>) {
			retired.push(visited);
		},
	};
	source.dependents.add(dependent);
	source.update(3);
	source.retire();
	expect(invalidated).toEqual([true]);
	expect(retired).toEqual([new Set()]);
});

test("failed sources expose a retained snapshot to watches and refuse a first watch without a value", async () => {
	const { FramedSource } = await import("../src/state/framed.ts");
	const batch = new Batch(() => {}, undefined),
		failure = new Error("failed read");
	class FramedValue extends FramedSource {
		put(value: number) {
			this.set(value);
		}
		fail(error: unknown) {
			this.failWith(error);
		}
	}
	const empty = new FramedValue(batch, { label: "empty", report() {} });
	empty.fail(failure);
	await expect(empty.watch(context)).rejects.toBe(failure);
	const source = new FramedValue(batch, { label: "retained", report() {} });
	source.put(1);
	source.fail(failure);
	const watch = await source.watch(context),
		seen: unknown[] = [];
	watch.start(async (call) => {
		seen.push(call);
	});
	for (let i = 0; i < 8; i++) await Promise.resolve();
	expect(seen).toContainEqual({ kind: "failed", error: failure });
	await watch.stop();
});

test("derived retirement is delivered once through a diamond even when its value is unchanged", async () => {
	const { Derive } = await import("../src/state/derive.ts"),
		{ Constant } = await import("../src/state/watchable.ts");
	const batch = new Batch(() => {}, undefined),
		source = new ValueSource(batch),
		fixed = new Constant<JsonValue>(2);
	const first = new Derive([source, fixed], ([value]) => Number(value) % 2, batch);
	first.attach(
		(value) => (value === source ? source : fixed),
		() => {},
	);
	const second = new Derive([source], () => 1, batch);
	second.attach(
		() => source,
		() => {},
	);
	const diamond = new Derive([first, second], () => 1, batch);
	diamond.attach(
		(value) => (value === first ? first : second),
		() => {},
	);
	const watch = await diamond.watch(context),
		calls: unknown[] = [];
	watch.start(async (call) => {
		calls.push(call);
	});
	batch.within(() => {
		source.update(3);
		source.retire();
	}, context);
	for (let i = 0; i < 8; i++) await Promise.resolve();
	expect(calls).toEqual([{ kind: "value", value: 1, ops: [], retired: true }]);
	first.sourceRetired(new Set([first]));
	await watch.stop();
	first.detach(new Error("closed"));
	second.detach(new Error("closed"));
	diamond.detach(new Error("closed"));
});

test("native sources expose their current value, flush within a batch and honor watch cancellation", async () => {
	const { FollowedSource } = await import("../src/state/native-source.ts"),
		{ withAbortSignal } = await import("../src/context/index.ts");
	const batch = new Batch(() => {}, undefined),
		controller = new AbortController(),
		flushed: unknown[] = [];
	class NativeValue extends FollowedSource<number> {
		value = 7;
		close() {
			this.end();
		}
	}
	const source = new NativeValue(batch);
	expect(source.current()).toBe(7);
	source.flushing((ctx) => flushed.push(ctx));
	batch.within(() => {}, context);
	expect(flushed).toEqual([context]);
	const watch = await source.watch(withAbortSignal(controller.signal, context));
	watch.start(async () => {});
	controller.abort();
	await watch.stop();
	expect(source.watched).toBe(false);
	source.close();
	source.flushing(() => {
		throw Error("closed source flushed");
	});
});

test("JSON watches reject reentrant attachment and end after pending delivery", async () => {
	const { withAbortSignal } = await import("../src/context/index.ts"),
		{ FramedSource } = await import("../src/state/framed.ts");
	const batch = new Batch(() => {}, undefined),
		source = new ValueSource(batch),
		controller = new AbortController();
	expect(() => batch.run(() => source.openWatch(context))).toThrow("inside a commit");
	const watch = await source.watch(withAbortSignal(controller.signal, context));
	watch.start(async () => {});
	source.settle();
	for (let i = 0; i < 8; i++) await Promise.resolve();
	expect(source.watched).toBe(false);
	await watch.stop();
	class FramedValue extends FramedSource {
		put(value: number) {
			this.set(value);
		}
		fail(error: unknown) {
			this.failWith(error);
		}
	}
	const framed = new FramedValue(batch, { label: "framed", report() {} }),
		invalidated: unknown[] = [];
	framed.dependents.add({
		invalidate() {
			invalidated.push(true);
		},
		sourceRetired() {},
	});
	expect(framed.ready).toBe(false);
	framed.put(1);
	expect(framed.ready).toBe(true);
	framed.fail(Error("unavailable"));
	expect(framed.ready).toBe(false);
	expect(invalidated).toEqual([true, true]);
});
