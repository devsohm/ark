import { expect, test } from "vitest";
import { applyImmutable, decoder, encoder, overlap, PendingOps, type Op } from "../src/json-changes/index.ts";

test("compact repeated set and delete operations retain their path and replay in order", () => {
	const initial = { label: "old", untouched: { value: 17 } };
	const operations: Op[] = [
		["s", ["label"], "first"],
		["s", ["label"], "second"],
		["d", ["label"]],
		["s", ["label"], "third"],
		["d", ["label"]],
	];
	const wire = encoder().encode(operations),
		replayed = decoder().decode(wire);
	expect(replayed).toEqual(operations);
	expect(applyImmutable(initial, replayed)).toEqual({ untouched: { value: 17 } });
	expect(initial).toEqual({ label: "old", untouched: { value: 17 } });
});

test.each(["root", "nested"] as const)("consecutive compact %s array permutations preserve every item", (location) => {
	const path = location === "root" ? [] : ["rows"];
	const operations: Op[] = [
		["m", path, [2, 0, 1]],
		["m", path, [1, 2, 0]],
		["p", path, 1, 1, ["replacement"]],
		["m", path, [2, 1, 0]],
	];
	const initial = location === "root" ? ["a", "b", "c"] : { rows: ["a", "b", "c"], kept: true };
	const replayed = decoder().decode(encoder().encode(operations));
	expect(replayed).toEqual(operations);
	expect(applyImmutable(initial, replayed)).toEqual(
		location === "root" ? ["c", "replacement", "a"] : { rows: ["c", "replacement", "a"], kept: true },
	);
	expect(initial).toEqual(location === "root" ? ["a", "b", "c"] : { rows: ["a", "b", "c"], kept: true });
});

test("a replacement inside a queued batch discards earlier pending writes and retains later writes", () => {
	const pending = new PendingOps();
	pending.push([["s", ["text"], "discarded"]]);
	pending.push([
		["a", ["text"], " and discarded"],
		["r", { text: "new", rows: [1] }],
		["a", ["text"], " tail"],
	]);
	const taken = pending.take();
	expect(taken.kind).toBe("ops");
	if (taken.kind !== "ops") throw new Error("The bounded batch unexpectedly overflowed");
	expect(taken.ops).toEqual([
		["r", { text: "new", rows: [1] }],
		["a", ["text"], " tail"],
	]);
	expect(applyImmutable({ text: "old", rows: [0] }, taken.ops)).toEqual({ text: "new tail", rows: [1] });
	expect(pending.take()).toEqual({ kind: "ops", ops: [] });
});

test.each([1, 2, 64])("bounded text overlap agrees with a full suffix search when probe=%s", (probe) => {
	const values = ["", "a", "aaaa", "ababab", "prefix tail", "tail suffix", "界a界", "x😀x", "😀xy"];
	for (const before of values)
		for (const after of values)
			for (const scan of [0, 1, 3, 100]) {
				let expected = 0;
				for (let length = Math.min(before.length, after.length, scan); length > 0; length--)
					if (before.endsWith(after.slice(0, length))) {
						expected = length;
						break;
					}
				expect(overlap(before, after, scan, probe, 100), JSON.stringify({ before, after, scan, probe })).toBe(expected);
			}
});

test("repetitive text respects its overlap search budget without inventing a shared suffix", () => {
	const before = "a".repeat(30) + "ab";
	expect(overlap(before, "abc", 100, 64, 1)).toBe(0);
	expect(overlap(before, "abc", 100, 64, 100)).toBe(2);
	expect(overlap(before, "different", 100, 64, 100)).toBe(0);
});
