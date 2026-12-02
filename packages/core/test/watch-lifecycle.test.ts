import { getEventListeners } from "node:events";
import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { NativeWatch, type NativeWatchCall, Watch, type WatchCall } from "../src/watch.ts";

test("watch admission and termination reject reuse and detach cancellation once", async () => {
	const controller = new AbortController();
	let detached = 0;
	const watch = new Watch(
		0,
		() => detached++,
		() => {},
	);
	watch.observeAbort(controller.signal);
	expect(getEventListeners(controller.signal, "abort")).toHaveLength(1);
	expect(() => watch.observeAbort(controller.signal)).toThrow("already installed");
	watch.start(async () => {});
	expect(() => watch.start(async () => {})).toThrow("already started");
	watch.advance({ kind: "value", value: 1, ops: [["r", 1]], retired: false }, context);
	expect(await watch.stop()).toEqual({ kind: "stopped" });
	watch.advance({ kind: "value", value: 2, ops: [["r", 2]], retired: false }, context);
	watch.endAfterDelivery();
	watch.endAfterDelivery();
	controller.abort();
	expect(await watch.closed).toEqual({ kind: "stopped" });
	expect(watch.value).toBe(0);
	expect(detached).toBe(1);
	expect(getEventListeners(controller.signal, "abort")).toEqual([]);
	const stopped = new Watch(
		0,
		() => {},
		() => {},
	);
	await stopped.stop();
	expect(() => stopped.start(async () => {})).toThrow("stopped");
	expect(() => stopped.observeAbort(controller.signal)).not.toThrow();
});

test.each([
	[new Error("listener failed"), "listener failed"],
	["listener failed", "listener failed"],
	[
		{
			[Symbol.toPrimitive]() {
				throw new Error("cannot stringify");
			},
		},
		"[object Object]",
	],
])("listener rejection ends the watch and reports the original cause", async (failure, message) => {
	const reports: unknown[] = [];
	let detached = 0;
	const watch = new Watch(
		0,
		() => detached++,
		(error) => reports.push(error),
	);
	watch.start(async () => {
		throw failure;
	});
	watch.advance({ kind: "value", value: 1, ops: [["r", 1]], retired: false }, context);
	expect(await watch.closed).toMatchObject({ kind: "listener_error", error: { message } });
	expect(reports).toEqual([failure]);
	expect(detached).toBe(1);
	expect(watch.value).toBe(1);
});

test("stopping a busy listener keeps its terminal result when the listener later rejects", async () => {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const exited = Promise.withResolvers<void>();
	const reports: unknown[] = [];
	const watch = new Watch(
		0,
		() => {},
		(error) => reports.push(error),
	);
	watch.start(async () => {
		entered.resolve();
		await release.promise;
		exited.resolve();
		throw new Error("late rejection");
	});
	watch.advance({ kind: "value", value: 1, ops: [["r", 1]], retired: false }, context);
	await entered.promise;
	expect(await watch.stop()).toEqual({ kind: "stopped" });
	release.resolve();
	await exited.promise;
	expect(await watch.closed).toEqual({ kind: "stopped" });
	expect(reports).toEqual([]);
});

test.each([false, true])(
	"native overflow delivers the newest snapshot with a replacement function: %s",
	async (replace) => {
		let replacements = 0;
		const snapshot = { value: "snapshot" };
		const latest = { value: "latest" };
		const watch = new NativeWatch(
			{ value: "initial" },
			() => {},
			() => {},
			replace
				? () => {
						replacements++;
						return snapshot;
					}
				: undefined,
		);
		for (let index = 0; index < 101; index++) watch.advance(index === 100 ? latest : { value: String(index) }, context);
		const calls: NativeWatchCall<typeof latest>[] = [];
		watch.start(async (call) => {
			calls.push(call);
		});
		watch.endAfterDelivery();
		watch.endAfterDelivery();
		watch.advance({ value: "ignored" }, context);
		watch.fail(new Error("ignored"), context);
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(calls).toEqual([{ kind: "value", value: replace ? snapshot : latest }]);
		expect(watch.value).toBe(replace ? snapshot : latest);
		expect(replacements).toBe(replace ? 1 : 0);
	},
);

test("native failures discard queued values and recovery delivers the next identity", async () => {
	const failure = new Error("temporarily unavailable");
	const recovered = { value: 3 };
	const watch = new NativeWatch(
		{ value: 0 },
		() => {},
		() => {},
	);
	const seenFailure = Promise.withResolvers<void>();
	const calls: NativeWatchCall<typeof recovered>[] = [];
	watch.start(async (call) => {
		calls.push(call);
		if (call.kind === "failed") seenFailure.resolve();
	});
	watch.advance({ value: 1 }, context);
	watch.advance({ value: 2 }, context);
	watch.fail(failure, context);
	await seenFailure.promise;
	expect(watch.value).toEqual({ value: 0 });
	watch.advance(recovered, context);
	watch.endAfterDelivery();
	expect(await watch.closed).toEqual({ kind: "ended" });
	expect(calls).toEqual([
		{ kind: "failed", error: failure },
		{ kind: "value", value: recovered },
	]);
	expect(watch.value).toBe(recovered);
});

test("a JSON failure preserves the last delivered value and recovery replaces its root", async () => {
	const failure = new Error("temporarily unavailable");
	const seenFailure = Promise.withResolvers<void>();
	const calls: WatchCall<number>[] = [];
	const watch = new Watch(
		0,
		() => {},
		() => {},
	);
	watch.start(async (call) => {
		calls.push(call);
		if (call.kind === "failed") seenFailure.resolve();
	});
	watch.advance({ kind: "value", value: 1, ops: [["r", 1]], retired: false }, context);
	watch.fail(failure, context);
	await seenFailure.promise;
	expect(watch.value).toBe(0);
	watch.advance({ kind: "value", value: 2, ops: [], retired: true }, context);
	watch.endAfterDelivery();
	expect(await watch.closed).toEqual({ kind: "ended" });
	expect(calls).toEqual([
		{ kind: "failed", error: failure },
		{ kind: "value", value: 2, ops: [["r", 2]], retired: true },
	]);
});
