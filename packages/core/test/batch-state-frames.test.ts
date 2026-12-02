import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { applyImmutable } from "../src/json-changes/index.ts";
import type { JsonValue } from "../src/json.ts";
import { Batch, Derive, FramedSource, Source } from "../src/state/internal.ts";
import type { WatchCall } from "../src/watch.ts";

const failure = new Error("No reading available");
const reading = (value: number) => ({ value, updated: value >= 11 });
class Input extends Source {
	#value = 10;
	get value(): number {
		return this.#value;
	}
	put(value: number): void {
		this.#value = value;
		this.changed();
	}
	deliver(): void {}
}
class Snapshot extends FramedSource {
	put(value: number): void {
		if (value < 0) this.failWith(failure);
		else this.set(reading(value));
	}
	finish(): void {
		this.end(new Error("Closed"));
	}
}
function fixture(kind: "snapshot" | "derived") {
	const errors: unknown[] = [],
		reports: unknown[] = [],
		calls: WatchCall<JsonValue>[] = [];
	const batch = new Batch((error) => errors.push(error), undefined);
	const input = new Input(batch),
		snapshot = new Snapshot(batch, { label: "sensor", report: (error) => reports.push(error) });
	const derive = new Derive(
		[input],
		([value]) => {
			if (typeof value !== "number") throw new Error("Reading must be numeric");
			if (value < 0) throw failure;
			return reading(value);
		},
		batch,
	);
	derive.attach(
		(source) => {
			if (source instanceof Source) return source;
			throw new Error("Missing input");
		},
		(error) => reports.push(error),
	);
	batch.commit(() => snapshot.put(10), context);
	const source = kind === "snapshot" ? snapshot : derive;
	const initial = source.value;
	source.subscribe({
		advance: (call) => {
			calls.push(call);
		},
		end() {},
		endAfterDelivery() {},
	});
	return {
		source,
		initial,
		batch,
		errors,
		reports,
		calls,
		input,
		set: (value: number) => (kind === "snapshot" ? snapshot.put(value) : input.put(value)),
		snapshot,
	};
}
function replay(before: JsonValue, call: WatchCall<JsonValue> | undefined): JsonValue {
	if (call?.kind !== "value") throw new Error("Expected a value frame");
	const result = applyImmutable(before, call.ops);
	expect(result).toEqual(call.value);
	return result;
}

for (const kind of ["snapshot", "derived"] as const) {
	test(`${kind} publishes the final reading once when a commit reads between updates`, () => {
		const f = fixture(kind);
		f.batch.commit(() => {
			f.set(11);
			expect(f.source.value).toEqual(reading(11));
			f.set(12);
		}, context);
		expect(f.errors).toEqual([]);
		expect(f.calls).toHaveLength(1);
		expect(replay(f.initial, f.calls[0])).toEqual(reading(12));
		f.batch.commit(() => f.set(14), context);
		expect(f.calls).toHaveLength(2);
		expect(replay(reading(12), f.calls[1])).toEqual(reading(14));
	});
	test(`${kind} suppresses an intermediate reading when the commit restores the original value`, () => {
		const f = fixture(kind);
		f.batch.commit(() => {
			f.set(15);
			expect(f.source.value).toEqual(reading(15));
			f.set(10);
		}, context);
		expect(f.source.value).toEqual(f.initial);
		expect(f.calls).toEqual([]);
		expect(f.errors).toEqual([]);
	});
	test(`${kind} publishes a recovered value without exposing a failure from inside the commit`, () => {
		const f = fixture(kind);
		f.batch.commit(() => {
			f.set(-1);
			expect(() => f.source.value).toThrow(failure);
			f.set(16);
		}, context);
		expect(f.calls).toHaveLength(1);
		expect(replay(f.initial, f.calls[0])).toEqual(reading(16));
		expect(f.reports).toEqual([failure]);
	});
	test(`${kind} publishes one final failure and later recovers with a complete replacement`, () => {
		const f = fixture(kind);
		f.batch.commit(() => {
			f.set(12);
			expect(f.source.value).toEqual(reading(12));
			f.set(-1);
		}, context);
		expect(f.calls).toEqual([{ kind: "failed", error: failure }]);
		f.batch.commit(() => {
			f.set(-2);
			expect(() => f.source.value).toThrow(failure);
		}, context);
		expect(f.calls).toHaveLength(1);
		f.batch.commit(() => {
			f.set(13);
			f.set(17);
		}, context);
		expect(f.calls).toHaveLength(2);
		expect(f.calls[1]).toMatchObject({ kind: "value", value: reading(17), ops: [["r", reading(17)]] });
		expect(f.errors).toEqual([]);
	});
}

test("derived descendants publish one replayable frame each after repeated reads in one commit", () => {
	const f = fixture("derived"),
		outer = new Derive(
			[f.source],
			([value]) => {
				if (typeof value !== "object" || value === null || !("value" in value) || typeof value.value !== "number")
					throw new Error("Missing reading");
				return { reading: reading(value.value) };
			},
			f.batch,
		);
	outer.attach(
		(source) => {
			if (source instanceof Source) return source;
			throw new Error("Missing source");
		},
		() => {},
	);
	const before = outer.value,
		calls: WatchCall<JsonValue>[] = [];
	outer.subscribe({
		advance: (call) => {
			calls.push(call);
		},
		end() {},
		endAfterDelivery() {},
	});
	f.batch.commit(() => {
		f.set(12);
		expect(outer.value).toEqual({ reading: reading(12) });
		f.set(13);
		void f.source.value;
		f.set(18);
	}, context);
	expect(f.calls).toHaveLength(1);
	expect(calls).toHaveLength(1);
	expect(replay(before, calls[0])).toEqual({ reading: reading(18) });
});

test("an ended framed source drops updates still queued in its closing commit", () => {
	const f = fixture("snapshot");
	f.batch.commit(() => {
		f.set(12);
		f.snapshot.finish();
		f.set(13);
	}, context);
	expect(f.calls).toEqual([]);
	expect(f.errors).toEqual([]);
	expect(f.snapshot.detached).toBe(true);
});
