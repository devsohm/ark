import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../src/context/index.ts";
import {
	Batch,
	FollowedSource,
	FramedSource,
	WritableSource,
	type BatchError,
	type NativeObserver,
} from "../src/state/internal.ts";
import type { JsonValue } from "../src/json.ts";
import type { NativeWatchCall, WatchEnd } from "../src/watch.ts";

class NativeCell extends FollowedSource<number> {
	#value = 1;
	get value() {
		return this.#value;
	}
	set(value: number) {
		this.#value = value;
		this.changed();
	}
	close() {
		this.end();
	}
}

test("a JavaScript listener omission does not prevent stopping a watch and obtaining a fresh snapshot", async () => {
	const reports: BatchError[] = [];
	const batch = new Batch((error) => reports.push(error), undefined);
	const source = new NativeCell(batch);
	const watch = await source.watch(context);
	try {
		Reflect.apply(watch.start, watch, [undefined]);
		batch.commit(() => source.set(2), context);
		await Promise.resolve();
		expect(await watch.stop()).toEqual({ kind: "stopped" });
		expect(source.watched).toBe(false);
		const fresh = await source.watch(context);
		expect(fresh.value).toBe(2);
		expect(await fresh.stop()).toEqual({ kind: "stopped" });
		expect(reports).toEqual([]);
	} finally {
		await watch.stop();
		source.close();
	}
});

test("removing the last native observer before batch delivery cancels its queued notification", () => {
	const errors: BatchError[] = [],
		calls: NativeWatchCall<number>[] = [];
	const batch = new Batch((error) => errors.push(error), undefined);
	const source = new NativeCell(batch);
	const observation = source.observe({ advance: (call) => calls.push(call), end() {} }, context);
	try {
		batch.commit(() => {
			source.set(2);
			observation.detach();
		}, context);
		expect(calls).toEqual([]);
		expect(source.value).toBe(2);
		expect(source.watched).toBe(false);
		expect(errors).toEqual([]);
	} finally {
		observation.detach();
		source.close();
	}
});

test("cancelling a repeated observer registration after detachment emits no stale end notification", () => {
	const batch = new Batch(() => {}, undefined),
		source = new NativeCell(batch);
	const controller = new AbortController(),
		ends: WatchEnd[] = [];
	const observer: NativeObserver<number> = { advance() {}, end: (end) => ends.push(end) };
	const first = source.observe(observer, withAbortSignal(controller.signal, context));
	const second = source.observe(observer, withAbortSignal(controller.signal, context));
	try {
		second.detach();
		first.detach();
		controller.abort();
		expect(ends).toEqual([]);
		expect(source.watched).toBe(false);
	} finally {
		controller.abort();
		source.close();
	}
});

test("a framed source that has ended ignores later values and failures", async () => {
	const reports: unknown[] = [],
		batch = new Batch((error) => reports.push(error), undefined);
	class Cell extends FramedSource {
		put(value: JsonValue) {
			this.set(value);
		}
		fail(error: Error) {
			this.failWith(error);
		}
		close(error: Error) {
			this.end(error);
		}
	}
	const source = new Cell(batch, { label: "ended cell", report: (error) => reports.push(error) });
	source.put("saved");
	const watch = await source.watch(context),
		reason = new Error("owner stopped");
	batch.commit(() => {
		source.close(reason);
		source.put("ignored");
		source.fail(new Error("ignored failure"));
	}, context);
	expect(await watch.closed).toEqual({ kind: "ended" });
	expect(() => source.value).toThrow(reason);
	expect(source.detached).toBe(true);
	expect(reports).toEqual([]);
});

test("an owner ending a writable source during its lifetime check prevents a later value from publishing", () => {
	const batch = new Batch(() => {}, undefined),
		reason = new Error("owner ended during check");
	const source = new WritableSource(
		1,
		{
			context,
			assertUsable() {
				source.detach(reason);
			},
		},
		batch,
	);
	const ends: WatchEnd[] = [];
	source.observe(
		{
			advance() {
				throw new Error("An ended source published a value");
			},
			end: (end) => ends.push(end),
		},
		context,
	);
	source.set(2);
	expect(source.value).toBe(1);
	expect(ends).toEqual([{ kind: "ended" }]);
	expect(() => source.set(3)).toThrow(reason);
});
