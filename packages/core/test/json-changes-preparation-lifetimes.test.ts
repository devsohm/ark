import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { applyImmutable, track } from "../src/json-changes/index.ts";

test.each([1, 2])("reverting %s properties prepares no changes and still advances the adopted revision", (count) => {
	const initial = { first: 1, second: 2 },
		tracker = track(initial),
		change = tracker.beginChange();
	change.state.first = 3;
	if (count === 2) change.state.second = 4;
	change.state.first = 1;
	if (count === 2) change.state.second = 2;
	const prepared = change.prepare();
	expect(prepared.ops).toEqual([]);
	expect(prepared.value).toBe(initial);
	expect(applyImmutable(initial, prepared.ops)).toBe(initial);
	tracker.adopt(prepared);
	expect(tracker.value).toBe(initial);
	expect(tracker.revision).toBe(1);
	expect(initial).toEqual({ first: 1, second: 2 });
});

test("removing newly inserted properties leaves the committed object unchanged", () => {
	const initial: Record<string, number> = {},
		tracker = track(initial),
		change = tracker.beginChange();
	change.state.first = 1;
	change.state.second = 2;
	delete change.state.first;
	delete change.state.second;
	const prepared = change.prepare();
	expect(prepared.ops).toEqual([]);
	expect(prepared.value).toBe(initial);
	tracker.adopt(prepared);
	expect(tracker.value).toBe(initial);
	expect(tracker.revision).toBe(1);
	expect(Object.keys(initial)).toEqual([]);
});

test("removing a middle insertion reconnects the original array without changing its revision value", () => {
	const initial = { values: [1, 2, 3, 4, 5] },
		tracker = track(initial),
		change = tracker.beginChange();
	change.state.values.splice(2, 0, 8, 9);
	change.state.values.splice(2, 2);
	const prepared = change.prepare();
	expect(prepared.ops).toEqual([]);
	expect(prepared.value).toBe(initial);
	tracker.adopt(prepared);
	expect(tracker.value.values).toBe(initial.values);
	expect(initial.values).toEqual([1, 2, 3, 4, 5]);
});

test.each(["__proto__", "constructor", "prototype"])(
	"edits below an existing %s data property replay without traversing a reserved path",
	(key) => {
		const entries: Record<string, { nested: { count: number } }> = Object.fromEntries([
			[key, { nested: { count: 1 } }],
		]);
		const initial = { entries, stable: { label: "unchanged" } },
			tracker = track(initial),
			change = tracker.beginChange();
		change.state.entries[key].nested.count = 2;
		const prepared = change.prepare(),
			replica = applyImmutable(initial, prepared.ops);
		expect(prepared.value.entries[key].nested.count).toBe(2);
		expect(replica).toEqual(prepared.value);
		expect(prepared.value.stable).toBe(initial.stable);
		expect(entries[key].nested.count).toBe(1);
		expect(Object.getPrototypeOf(entries)).toBe(Object.prototype);
		tracker.adopt(prepared);
		expect(tracker.value).toBe(prepared.value);
	},
);

test("overlapping dense parent and nested-array edits retain every change and replay once", () => {
	const initial = {
		rows: Array.from({ length: 256 }, (_, id) => ({ count: 0, items: id === 0 ? Array<number>(256).fill(0) : [] })),
		stable: { label: "unchanged" },
	};
	const tracker = track(initial),
		change = tracker.beginChange();
	for (const row of change.state.rows) row.count = 1;
	for (let index = 0; index < 256; index++) change.state.rows[0].items[index] = index + 1;
	const expected = {
		rows: initial.rows.map((row, index) => ({ count: 1, items: index === 0 ? row.items.map((_, i) => i + 1) : [] })),
		stable: { label: "unchanged" },
	};
	const prepared = change.prepare();
	expect(prepared.value).toEqual(expected);
	expect(applyImmutable(initial, prepared.ops)).toEqual(expected);
	expect(prepared.value.stable).toBe(initial.stable);
	expect(initial.rows.every((row) => row.count === 0 && row.items.every((value) => value === 0))).toBe(true);
	tracker.adopt(prepared);
	expect(tracker.value).toEqual(expected);
	expect(tracker.revision).toBe(1);
});

test("preparation at the process stack limit releases the failed draft and permits a later commit", () => {
	const output = execFileSync(
		process.execPath,
		[
			"--stack-size=256",
			fileURLToPath(new URL("../../../test/fixtures/delta-stack-cleanup.mjs", import.meta.url)),
			fileURLToPath(new URL("../src/json-changes/index.ts", import.meta.url)),
		],
		{ encoding: "utf8", timeout: 10_000 },
	);
	expect(output).toBe("delta-stack-cleanup: passed\n");
});
