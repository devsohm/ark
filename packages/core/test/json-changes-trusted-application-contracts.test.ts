import { expect, test } from "vitest";
import { applyImmutableTrusted } from "../src/json-changes/apply-immutable-trusted.ts";
import { type Op } from "../src/json-changes/index.ts";
import type { JsonValue } from "../src/json.ts";

test("the trusted applier replays structural and text operations while sharing untouched branches", () => {
	const initial = { list: [0, 1, 2], text: "hello", nested: { value: 0 }, stable: { value: "unchanged" } };
	const operations: Op[] = [
		["p", ["list"], 1, 1, [3, 4]],
		["p", ["list"], 0, 2, [5]],
		["p", ["list"], 1, 1, [9]],
		["m", ["list"], [2, 0, 1]],
		["d", ["list", 0]],
		["a", ["text"], " world"],
		["t", ["text"], 6],
		["s", ["nested", "value"], 7],
		["s", ["nested", "other"], 8],
		["d", ["nested", "other"]],
	];
	const result = applyImmutableTrusted(initial, operations);
	expect(result).toEqual({ list: [5, 9], text: "world", nested: { value: 7 }, stable: { value: "unchanged" } });
	expect(result.stable).toBe(initial.stable);
	expect(result.list).not.toBe(initial.list);
	expect(result.nested).not.toBe(initial.nested);
	expect(initial).toEqual({ list: [0, 1, 2], text: "hello", nested: { value: 0 }, stable: { value: "unchanged" } });
});

test("root arrays and root replacements remain immutable throughout subsequent edits", () => {
	const array = [1, 2];
	expect(
		applyImmutableTrusted(array, [
			["p", [], 2, 0, [3]],
			["m", [], [2, 0, 1]],
		]),
	).toEqual([3, 1, 2]);
	expect(array).toEqual([1, 2]);
	const replacement = { text: "new" };
	expect(
		applyImmutableTrusted({ text: "old" }, [
			["r", replacement],
			["a", ["text"], " value"],
		]),
	).toEqual({ text: "new value" });
	expect(replacement).toEqual({ text: "new" });
});

test("edits retain a null-prototype record and its unrelated data", () => {
	const value = Object.assign(Object.create(null), { count: 1, text: "abc" });
	const result = applyImmutableTrusted(value, [
		["s", ["count"], 2],
		["t", ["text"], 1],
	]);
	expect(Object.getPrototypeOf(result)).toBeNull();
	expect({ ...result }).toEqual({ count: 2, text: "bc" });
	expect({ ...value }).toEqual({ count: 1, text: "abc" });
});

test.each([
	[1, ["s", ["value"], 2]],
	[{ child: 1 }, ["s", ["child", "value"], 2]],
	[{}, ["p", [], 0, 0, [1]]],
	[
		[1, 2],
		["m", [], [0]],
	],
	[[1], ["d", ["field"]]],
	[{ value: 1 }, ["a", ["value"], "suffix"]],
	[{ value: 1 }, ["t", ["value"], 1]],
] satisfies [JsonValue, Op][])(
	"an incompatible operation target %j fails before modifying its base",
	(value, operation) => {
		const original = structuredClone(value);
		expect(() => applyImmutableTrusted(value, [operation])).toThrow(TypeError);
		expect(value).toEqual(original);
	},
);
