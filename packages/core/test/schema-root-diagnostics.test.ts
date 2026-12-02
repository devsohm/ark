import { expect, test } from "vitest";
import { Type } from "typebox";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { snapshotSchema } from "../src/contracts/snapshot.ts";
import { validatorFor } from "../src/data/validator.ts";

test("conflicting root constraints retain both diagnostics in keyword order", () => {
	const validator = validatorFor(
		snapshotSchema({ type: "string", minLength: 2, maxLength: 0 }, "conflicting-limits"),
		context,
	);
	expect(validator.check("x")).toBe(false);
	expect(validator.errors("x")).toEqual([
		{ path: "", message: "expected at least 2 characters" },
		{ path: "", message: "expected at most 0 characters" },
	]);
});

test("an empty schema union refuses every value and explains the failure at its root", () => {
	const validator = validatorFor(snapshotSchema({ anyOf: [] }, "empty-union"), context);
	for (const value of [null, false, 0, "text", [], {}]) {
		expect(validator.check(value)).toBe(false);
		expect(validator.errors(value)).toEqual([{ path: "", message: "must match a schema in anyOf" }]);
	}
});

test("an unspecified property map in one alternative cannot hide the other alternative's field error", () => {
	const validator = validatorFor(
		{
			schema: {
				anyOf: [
					{ type: "object", properties: undefined, required: ["a"] },
					{ type: "object", properties: { b: { type: "string" } } },
				],
			},
		},
		context,
	);
	expect(validator.check({ a: 1 })).toBe(true);
	expect(validator.check({ b: 1 })).toBe(false);
	expect(validator.errors({ b: 1 })).toEqual([{ path: "/b", message: "expected string, got integer" }]);
});

test("validation leaves frozen schema annotations unchanged", () => {
	const schema = Type.Integer(),
		describe = () => "An integer value";
	Object.defineProperty(schema, "description", { get: describe, enumerable: true });
	Object.freeze(schema);
	const validator = validatorFor({ schema }, context);
	expect(validator.check(3)).toBe(true);
	expect(validator.check("three")).toBe(false);
	expect(validator.errors("three")).toEqual([{ path: "", message: "expected integer, got string" }]);
	expect(Object.getOwnPropertyDescriptor(schema, "description")).toMatchObject({ get: describe, configurable: false });
});

test("an unselected nested union cannot add errors to the selected outer variant", () => {
	const validator = validatorFor(
		snapshotSchema(
			{
				anyOf: [
					{
						type: "object",
						properties: {
							kind: { const: "nested" },
							payload: {
								anyOf: [
									{ type: "object", properties: { x: { type: "integer" } }, required: ["x"] },
									{ type: "object", properties: { y: { type: "integer" } }, required: ["y"] },
								],
							},
						},
						required: ["kind", "payload"],
					},
					{
						type: "object",
						properties: { kind: { const: "plain" }, value: { type: "integer" } },
						required: ["kind", "value"],
					},
				],
			},
			"nested-selection",
		),
		context,
	);
	const input = { kind: "plain", value: "bad", payload: {} };
	expect(validator.check(input)).toBe(false);
	expect(validator.errors(input)).toEqual([{ path: "/value", message: "expected integer, got string" }]);
});
