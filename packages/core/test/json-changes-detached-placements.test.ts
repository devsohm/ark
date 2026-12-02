import { expect, test } from "vitest";
import { applyImmutable, track } from "../src/json-changes/index.ts";

test.each(["base", "inserted"] as const)(
	"replacing a %s array element disconnects its retained draft from the new revision",
	(origin) => {
		const rows = [{ nested: { count: 0 } }, { nested: { count: 1 } }];
		const initial = { rows: origin === "base" ? rows : [], stable: { text: "saved" } };
		const tracker = track(initial),
			change = tracker.beginChange();
		if (origin === "inserted") change.state.rows.push(...rows);
		const removed = change.state.rows[0]!.nested;
		removed.count = 7;
		change.state.rows[0] = { nested: { count: 20 } };
		removed.count = 99;
		change.state.rows[1]!.nested.count = 2;
		const prepared = change.prepare();
		const expected = { rows: [{ nested: { count: 20 } }, { nested: { count: 2 } }], stable: { text: "saved" } };
		expect(prepared.value).toEqual(expected);
		expect(applyImmutable(initial, prepared.ops)).toEqual(expected);
		expect(prepared.value.stable).toBe(initial.stable);
		tracker.adopt(prepared);
		expect(tracker.value).toEqual(expected);
		expect(rows).toEqual([{ nested: { count: 0 } }, { nested: { count: 1 } }]);
	},
);

test("a dense nested edit and a later element replacement retain the replacement in both revision and replay", () => {
	const initial = {
		rows: Array.from({ length: 300 }, (_, id) => ({ id, count: 0 })),
		stable: { text: "saved" },
	};
	const tracker = track(initial),
		change = tracker.beginChange();
	for (const row of change.state.rows) row.count = row.id + 1;
	change.state.rows[0] = { id: -1, count: 1000 };
	const expected = {
		rows: [{ id: -1, count: 1000 }, ...initial.rows.slice(1).map(({ id }) => ({ id, count: id + 1 }))],
		stable: { text: "saved" },
	};
	const prepared = change.prepare();
	expect(prepared.ops).toEqual([["p", ["rows"], 0, 300, expected.rows]]);
	expect(prepared.value).toEqual(expected);
	expect(applyImmutable(initial, prepared.ops)).toEqual(expected);
	expect(prepared.value.stable).toBe(initial.stable);
	tracker.adopt(prepared);
	expect(initial.rows.every(({ count }) => count === 0)).toBe(true);
});

test("a deleted own property stays absent in the draft even when the prototype has that name", () => {
	const initial = { constructor: 7, keep: 1 };
	const tracker = track(initial),
		change = tracker.beginChange();
	Reflect.deleteProperty(change.state, "constructor");
	expect(Reflect.get(change.state, "constructor")).toBeUndefined();
	expect(Reflect.has(change.state, "constructor")).toBe(false);
	expect(Object.getOwnPropertyDescriptor(change.state, "constructor")).toBeUndefined();
	const prepared = change.prepare();
	expect(prepared.value).toEqual({ keep: 1 });
	expect(applyImmutable(initial, prepared.ops)).toEqual({ keep: 1 });
	tracker.adopt(prepared);
	expect(Object.getPrototypeOf(tracker.value)).toBe(Object.prototype);
	expect(initial).toEqual({ constructor: 7, keep: 1 });
});

test("default sorting preserves repeated values in lexical order and leaves the old array intact", () => {
	const initial = { values: [10, 2, 1, 2, 1], stable: { text: "saved" } };
	const tracker = track(initial),
		change = tracker.beginChange();
	change.state.values.sort();
	const prepared = change.prepare();
	const expected = { values: [1, 1, 10, 2, 2], stable: { text: "saved" } };
	expect(prepared.value).toEqual(expected);
	expect(applyImmutable(initial, prepared.ops)).toEqual(expected);
	expect(prepared.value.stable).toBe(initial.stable);
	tracker.adopt(prepared);
	expect(initial.values).toEqual([10, 2, 1, 2, 1]);
});
