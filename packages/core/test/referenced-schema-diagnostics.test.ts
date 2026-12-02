import { expect, test } from "vitest";
import { Settings } from "typebox/system";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { snapshotSchema } from "../src/contracts/snapshot.ts";
import { check, validatorFor } from "../src/data/validator.ts";

test("a false schema explains its root rejection", () => {
	const validator = validatorFor(snapshotSchema(false, "never"), context);
	expect(validator.check(7)).toBe(false);
	expect(validator.errors(7)).toEqual([{ path: "", message: "no value is allowed here" }]);
});

test.each([false, true])("a boolean reference keeps its sibling field constraint, reference=%s", (target) => {
	const validator = validatorFor(
		snapshotSchema(
			{
				$defs: { target },
				$ref: "#/$defs/target",
				type: "object",
				properties: { x: { type: "integer" } },
			},
			"boolean-reference-with-siblings",
		),
		context,
	);
	expect(validator.check({ x: "bad" })).toBe(false);
	expect(validator.errors({ x: "bad" })).toEqual([
		{ path: "/x", message: "expected integer, got string" },
		...(target ? [] : [{ path: "", message: "no value is allowed here" }]),
	]);
	expect(validator.check({ x: 7 })).toBe(target);
});

test.each(["integer", "boolean"])(
	"equally specific referenced alternatives explain the first declared %s branch",
	(first) => {
		const keys = first === "integer" ? ["number", "flag"] : ["flag", "number"];
		const validator = validatorFor(
			snapshotSchema(
				{
					$defs: { number: { type: "integer" }, flag: { type: "boolean" } },
					anyOf: keys.map((key) => ({ $ref: "#/$defs/" + key })),
				},
				"scalar-alternatives",
			),
			context,
		);
		expect(validator.check(7)).toBe(true);
		expect(validator.check(false)).toBe(true);
		expect(validator.check("wrong")).toBe(false);
		expect(validator.errors("wrong")).toEqual([{ path: "", message: `expected ${first}, got string` }]);
	},
);

test.each([false, true])("array positions choose union diagnostics independently, reversed=%s", (reversed) => {
	const validator = validatorFor(
		snapshotSchema(
			{
				type: "array",
				items: {
					anyOf: [
						{ type: "object", properties: { a: { type: "integer" } }, required: ["a"] },
						{ type: "object", properties: { b: { type: "integer" } }, required: ["b"] },
					],
				},
			},
			"per-position-union",
		),
		context,
	);
	const names = Array.from({ length: 12 }, (_, index) => ((index + Number(reversed)) % 2 === 0 ? "a" : "b"));
	const input = names.map((name) => ({ [name]: "bad" }));
	expect(validator.check(input)).toBe(false);
	expect(validator.errors(input)).toEqual(
		names.map((name, index) => ({
			path: `/${index}/${name}`,
			message: "expected integer, got string",
		})),
	);
	expect(() => check(validator, input, "args", context)).toThrowError(
		expect.objectContaining({ code: "invalid", reason: "args", details: { path: reversed ? "/0/b" : "/0/a" } }),
	);
	expect(validator.check([{ a: 1 }, { b: 2 }])).toBe(true);
});

test("complete diagnostics restore the caller's error limit after success and a throwing input getter", () => {
	const maximum = Settings.Get().maxErrors;
	const validator = validatorFor(
		snapshotSchema({ type: "object", properties: { value: { type: "integer" } } }, "throwing-input"),
		context,
	);
	const failure = new Error("Input value is unavailable");
	try {
		Settings.Set({ maxErrors: 1 });
		expect(validator.errors({ value: "bad" })).toEqual([{ path: "/value", message: "expected integer, got string" }]);
		expect(Settings.Get().maxErrors).toBe(1);
		expect(() =>
			validator.errors({
				get value() {
					throw failure;
				},
			}),
		).toThrow(failure);
		expect(Settings.Get().maxErrors).toBe(1);
	} finally {
		Settings.Set({ maxErrors: maximum });
	}
});

test("a rejected union tag in one array item retains the next item's field error", () => {
	const validator = validatorFor(
		snapshotSchema(
			{
				type: "object",
				properties: {
					items: {
						type: "array",
						items: {
							anyOf: [
								{
									type: "object",
									properties: { kind: { const: "a" }, name: { type: "string" } },
									required: ["kind", "name"],
								},
								{
									type: "object",
									properties: { kind: { const: "b" }, count: { type: "integer" } },
									required: ["kind", "count"],
								},
							],
						},
					},
				},
			},
			"per-position-tag",
		),
		context,
	);
	expect(validator.errors({ items: [{ kind: "unknown" }, { kind: "b", count: "bad" }] })).toEqual([
		{ path: "/items/0/kind", message: 'expected one of ["a","b"]' },
		{ path: "/items/1/count", message: "expected integer, got string" },
	]);
});

test("a validation limit changed by an input getter leaves the available alternative diagnostic usable", () => {
	const previous = Settings.Get().maxErrors;
	const validator = validatorFor(
		snapshotSchema(
			{
				anyOf: [
					{
						type: "object",
						properties: { a: { type: "integer" }, b: { type: "integer" } },
						required: ["a", "b"],
					},
					{ type: "object", properties: { b: { type: "string" } }, required: ["b"] },
				],
			},
			"changing-validation-limit",
		),
		context,
	);
	try {
		Settings.Set({ maxErrors: 8 });
		const input = {
			get a() {
				Settings.Set({ maxErrors: 0 });
				return "bad";
			},
			get b() {
				Settings.Set({ maxErrors: 8 });
				return 1;
			},
		};
		expect(validator.errors(input)).toEqual([{ path: "/b", message: "expected string, got integer" }]);
		expect(Settings.Get().maxErrors).toBe(8);
	} finally {
		Settings.Set({ maxErrors: previous });
	}
});
