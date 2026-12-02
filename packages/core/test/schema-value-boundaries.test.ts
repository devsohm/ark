import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { snapshotSchema } from "../src/contracts/snapshot.ts";
import { validatorFor } from "../src/data/validator.ts";
import { applyImmutable, track } from "../src/json-changes/index.ts";

test("a reference through a primitive schema field is refused without preventing later validation", () => {
	const schema = snapshotSchema(
		{
			type: "object",
			$defs: { value: { type: "integer" } },
			properties: { value: { $ref: "#/$defs/value/type/length" } },
		},
		"primitive-reference",
	);
	expect(() => validatorFor(schema, context)).toThrow();
	const valid = validatorFor(snapshotSchema({ type: "integer" }, "valid-after-refusal"), context);
	expect(valid.check(3)).toBe(true);
	expect(valid.errors("three")).toEqual([{ path: "", message: "expected integer, got string" }]);
});

test("boolean schemas accept any JSON value or reject every value with a root diagnostic", () => {
	const open = validatorFor(snapshotSchema(true, "open"), context);
	const closed = validatorFor(snapshotSchema(false, "closed"), context);
	for (const value of [null, false, 0, "text", [], { value: 1 }]) {
		expect(open.check(value)).toBe(true);
		expect(open.errors(value)).toEqual([]);
		expect(closed.check(value)).toBe(false);
		expect(closed.errors(value)).toEqual([{ path: "", message: "no value is allowed here" }]);
	}
});

test("a false union branch does not prevent its numeric alternative from accepting a value", () => {
	const validator = validatorFor(snapshotSchema({ anyOf: [false, { type: "number" }] }, "choice"), context);
	expect(validator.check(2)).toBe(true);
	expect(validator.errors(2)).toEqual([]);
	expect(validator.check("two")).toBe(false);
	const errors = validator.errors("two");
	expect(errors.length).toBeGreaterThan(0);
	expect(errors.every((error) => error.path === "" && error.message.length > 0)).toBe(true);
});

test("recursive schema diagnostics retain the nested value's path", () => {
	const validator = validatorFor(
		snapshotSchema(
			{
				$id: "urn:recursive-boundary",
				type: "object",
				properties: { label: { type: "string" }, next: { anyOf: [{ $ref: "#" }, { type: "null" }] } },
				required: ["label", "next"],
				additionalProperties: false,
			},
			"node",
		),
		context,
	);
	expect(validator.check({ label: "outer", next: { label: "inner", next: null } })).toBe(true);
	const invalid = { label: "outer", next: { label: 2, next: null } };
	expect(validator.check(invalid)).toBe(false);
	expect(validator.errors(invalid)).toContainEqual({ path: "/next/label", message: "expected string, got integer" });
});

test("deleting a reserved JSON property preserves prototypes and the previous revision", () => {
	const initial = Object.fromEntries([
		["constructor", 1],
		["stable", 2],
	]);
	const tracker = track(initial),
		change = tracker.beginChange();
	expect(Reflect.deleteProperty(change.state, "constructor")).toBe(true);
	const prepared = change.prepare();
	expect(prepared.value).toEqual({ stable: 2 });
	expect(Object.hasOwn(prepared.value, "constructor")).toBe(false);
	expect(Object.getPrototypeOf(prepared.value)).toBe(Object.prototype);
	expect(applyImmutable(initial, prepared.ops)).toEqual({ stable: 2 });
	expect(initial).toEqual({ constructor: 1, stable: 2 });
	tracker.adopt(prepared);
	expect(tracker.value).toEqual({ stable: 2 });
});

test("reentrant writes cannot alter a draft while its revision is being prepared", () => {
	let inspect = (): void => {};
	const initial = new Proxy(
		{ count: 0 },
		{
			ownKeys(target) {
				inspect();
				return Reflect.ownKeys(target);
			},
		},
	);
	const tracker = track(initial),
		change = tracker.beginChange(),
		draft = change.state;
	draft.count = 1;
	let refused = 0;
	inspect = () => {
		expect(() => {
			draft.count = 9;
		}).toThrow(TypeError);
		refused++;
	};
	const prepared = change.prepare();
	inspect = () => {};
	expect(refused).toBeGreaterThan(0);
	expect(prepared.value).toEqual({ count: 1 });
	expect(initial.count).toBe(0);
	tracker.adopt(prepared);
	expect(tracker.value).toEqual({ count: 1 });
});

test("sorting overwrites comparator writes to inserted elements just as a native array does", () => {
	const initial = { values: [2, 1] };
	const tracker = track(initial),
		change = tracker.beginChange();
	change.state.values.push(0);
	const expected = [2, 1, 0];
	expected.sort((a, b) => {
		expected[2] = 99;
		return a - b;
	});
	change.state.values.sort((a, b) => {
		change.state.values[2] = 99;
		return a - b;
	});
	const prepared = change.prepare();
	expect(prepared.value.values).toEqual(expected);
	expect(applyImmutable(initial, prepared.ops)).toEqual({ values: expected });
	expect(initial.values).toEqual([2, 1]);
	tracker.adopt(prepared);
	expect(tracker.value.values).toEqual([0, 1, 2]);
});

test("a large mixed scalar and dense-array change preserves every edit when replay is bounded", () => {
	const scalars = Object.fromEntries(Array.from({ length: 4096 }, (_, index) => [`field${index}`, 0]));
	const initial = { ...scalars, rows: Array.from({ length: 650 }, (_, id) => ({ id, count: 0 })) };
	const tracker = track(initial),
		change = tracker.beginChange();
	for (const key of Object.keys(scalars)) Reflect.set(change.state, key, 1);
	for (let index = 0; index < change.state.rows.length; index++) {
		if (index < 300 || index >= 350) change.state.rows[index].count = index + 1;
	}
	const expected = {
		...Object.fromEntries(Object.keys(scalars).map((key) => [key, 1])),
		rows: initial.rows.map((row, index) => ({ id: row.id, count: index < 300 || index >= 350 ? index + 1 : 0 })),
	};
	const prepared = change.prepare();
	expect(prepared.value).toEqual(expected);
	expect(applyImmutable(initial, prepared.ops)).toEqual(expected);
	expect(initial.rows.every((row) => row.count === 0)).toBe(true);
	expect(Reflect.get(initial, "field0")).toBe(0);
	tracker.adopt(prepared);
	expect(tracker.value).toEqual(expected);
});

test.each(["push", "pop", "shift", "unshift", "splice", "reverse", "sort", "fill", "copyWithin"] as const)(
	"a borrowed %s mutator follows native behavior for primitive receivers",
	(name) => {
		const tracker = track({ values: [3, 1, 2] }),
			change = tracker.beginChange();
		for (const receiver of [undefined, null, 7, true, "ab"]) {
			let expected: unknown, failure: unknown;
			try {
				expected = Reflect.apply(Array.prototype[name], receiver, []);
			} catch (error) {
				failure = error;
			}
			if (failure instanceof TypeError)
				expect(() => Reflect.apply(change.state.values[name], receiver, [])).toThrow(TypeError);
			else {
				expect(failure).toBeUndefined();
				expect(Reflect.apply(change.state.values[name], receiver, [])).toEqual(expected);
			}
		}
		const prepared = change.prepare();
		expect(prepared.ops).toEqual([]);
		expect(prepared.value).toBe(tracker.value);
		expect(tracker.value).toEqual({ values: [3, 1, 2] });
	},
);
