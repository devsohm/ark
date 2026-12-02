import type { JsonValue } from "../src/json.ts";
import { countingOnly } from "../src/telemetry/instrumentation.ts";
import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../src/context/index.ts";
import { InMemoryTelemetryContext } from "@ark/telemetry";
import { canonicalJson, canonicalJsonOnly, principalJson, principalKey } from "../src/data/principal.ts";

test("canonical values sort object keys and preserve array order, scalars and shared children", () => {
	const child = { z: 2, a: 1 };
	const values: JsonValue[] = [
		null,
		true,
		false,
		1,
		"text",
		[],
		{},
		[child, child],
		{ z: [true, null, "x"], a: child },
	];
	for (const value of values) {
		const encoded = canonicalJsonOnly(value, context);
		expect(JSON.parse(encoded)).toEqual(value);
		expect(canonicalJson(value, context)).toBe(encoded);
	}
	expect(canonicalJsonOnly({ b: 2, a: { d: 4, c: 3 } }, context)).toBe('{"a":{"c":3,"d":4},"b":2}');
	expect(canonicalJsonOnly(Object.assign(Object.create(null), { z: 1, a: 2 }), context)).toBe('{"a":2,"z":1}');
});

test("principal identity caches by object and key policy while serialization retains its own order", () => {
	const recorder = new InMemoryTelemetryContext(),
		ctx = withTelemetry(countingOnly(recorder), context);
	const principal = { kind: "user", z: 2, a: 1 };
	expect(principalJson(principal, ctx)).toBe('{"kind":"user","z":2,"a":1}');
	expect(principalJson(principal, ctx)).toBe(principalJson(principal, ctx));
	expect(principalKey(principal, ctx)).toBe('{"a":1,"kind":"user","z":2}');
	expect(principalKey(principal, ctx)).toBe(principalKey(principal, ctx));
	let calls = 0;
	const custom = () => String(++calls);
	expect(principalKey(principal, ctx, custom)).toBe("1");
	expect(principalKey(principal, ctx, custom)).toBe("1");
	expect(principalKey(principal, ctx, () => "other")).toBe("other");
	expect(calls).toBe(1);
	expect(recorder.getMetrics().filter((m) => m.name === "objects.data.walks")).toHaveLength(2);
});

const cycle: { child?: unknown } = {};
cycle.child = cycle;
const sparse = Array(2);
const arrayWithProperty = Object.assign([1], { extra: 1 });
const arrayWithSymbol = Object.assign([1], { [Symbol("key")]: 1 });
const accessor = Object.defineProperty({}, "x", {
	enumerable: true,
	get() {
		throw Error("read accessor");
	},
});
const hidden = Object.defineProperty({}, "x", { value: 1 });
const arrayAccessor = Object.defineProperty([1], "0", {
	get() {
		throw Error("read accessor");
	},
});
const alteredArray = Object.setPrototypeOf([1], null);
class RecordValue {
	value = 1;
}
class ArrayValue extends Array<number> {}
for (const [name, value] of Object.entries({
	undefined: undefined,
	NaN,
	Infinity,
	bigint: 1n,
	symbol: Symbol(),
	function: () => 1,
	cycle,
	sparse,
	arrayWithProperty,
	arrayWithSymbol,
	accessor,
	hidden,
	arrayAccessor,
	alteredArray,
	object: new RecordValue(),
	array: new ArrayValue(1),
	bytes: new Uint8Array([1]),
	symbolKey: { [Symbol()]: 1 },
}))
	test(`JSON-only canonicalization refuses ${name} without reading accessors`, () => {
		expect(() => canonicalJsonOnly(value, context)).toThrow("JSON only");
	});
