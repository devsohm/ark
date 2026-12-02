import { expect, test } from "vitest";
import { apply, applyImmutable, diffRevisions, PathError, type Op } from "../src/json-changes/index.ts";
import type { JsonValue } from "../src/json.ts";

const invalid: [string, JsonValue, Op][] = [
	["scalar parent", 1, ["s", ["child", "value"], 2]],
	["missing parent", {}, ["s", ["child", "value"], 2]],
	["scalar nested parent", { child: 1 }, ["s", ["child", "value"], 2]],
	["scalar root", null, ["s", ["value"], 2]],
	["non-array root splice", {}, ["p", [], 0, 0, [1]]],
	["non-array nested splice", { child: {} }, ["p", ["child"], 0, 0, [1]]],
	["wrong permutation length", [1, 2], ["m", [], [0]]],
	["deletion beyond the final array element", [1], ["d", [1]]],
	["append to missing text", {}, ["a", ["text"], "suffix"]],
	["append to a non-string", { text: 5 }, ["a", ["text"], "suffix"]],
	["trim a missing string", {}, ["t", ["text"], 1]],
	["trim a non-string", { text: 5 }, ["t", ["text"], 1]],
];
for (const [name, update] of [
	["mutable", apply],
	["immutable", applyImmutable],
] as const) {
	test.each(invalid)(`${name} application rejects %s before changing the value`, (_label, initial, operation) => {
		const before = structuredClone(initial),
			target = structuredClone(initial);
		expect(() => update(target, [operation])).toThrow(PathError);
		expect(target).toEqual(before);
	});
}

test("mutable array application handles root splices, deletion, permutation and inserts larger than one call argument batch", () => {
	const values = [1, 2, 3];
	expect(apply(values, [["d", [1]]])).toBe(values);
	expect(values).toEqual([1, 3]);
	apply(values, [
		["p", [], 1, 0, [2, 4]],
		["m", [], [3, 2, 1, 0]],
	]);
	expect(values).toEqual([3, 4, 2, 1]);
	const inserted = Array.from({ length: 12500 }, (_, index) => index);
	apply(values, [["p", [], 2, 1, inserted]]);
	expect(values).toEqual([3, 4, ...inserted, 1]);
});

test.each([false, true])(
	"large revision diffs replay null changes while preserving an unchanged payload=%s",
	(retainPayload) => {
		const entries = Array.from({ length: 2000 }, (_, index) => ["key" + String(index).padStart(70, "0"), 0]);
		const before = { fields: Object.fromEntries(entries), stable: retainPayload ? "x".repeat(200000) : "" };
		const after = { fields: Object.fromEntries(entries.map(([key]) => [key, null])), stable: before.stable };
		const original = JSON.stringify(before);
		const changes = diffRevisions(before, after);
		expect(applyImmutable(before, changes)).toEqual(after);
		expect(JSON.stringify(before)).toBe(original);
	},
);

test.each(["constructor", "prototype", "__proto__"])(
	"revision diffs replace changes below the reserved %s field safely",
	(key) => {
		const before = { nested: Object.fromEntries([[key, { count: 1 }]]), stable: [1, 2] };
		for (const count of [1, 2]) {
			const after = { nested: Object.fromEntries([[key, { count }]]), stable: before.stable };
			const operations = diffRevisions(before, after);
			const result = applyImmutable(before, operations);
			expect(result).toEqual(after);
			expect(Object.getPrototypeOf(result.nested)).toBe(Object.prototype);
			expect(before.nested[key]).toEqual({ count: 1 });
		}
	},
);

test("unrelated large arrays and duplicate-heavy subsequences replay without a shared anchor", () => {
	for (const [before, after] of [
		[
			Array.from({ length: 300 }, (_, id) => ({ id })),
			Array.from({ length: 301 }, (_, id) => ({ label: `new-${id}` })),
		],
		[Array.from({ length: 700 }, (_, id) => id % 2), [2, ...Array(1200).fill(1), 3]],
		[
			[1, 2, 3],
			[3, 2, 1, 0],
		],
	]) {
		const original = structuredClone(before);
		expect(applyImmutable(before, diffRevisions(before, after))).toEqual(after);
		expect(before).toEqual(original);
	}
});
