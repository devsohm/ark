import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT } from "../src/context/index.ts";
import { arr, obj, str, unknown } from "../src/contracts/index.ts";
import { isMessageData, MessageSchema } from "../src/contracts/message.ts";
import { check, validatorFor } from "../src/data/validator.ts";

test("typed array checks visit empty positions and report their item paths", () => {
	const validator = validatorFor({ schema: obj({ names: arr(str()) }) }, BACKGROUND_CONTEXT);
	const names = ["first", , "third"];
	expect(validator.check({ names })).toBe(false);
	expect(validator.errors({ names })).toEqual([{ path: "/names/1", message: "expected string, got undefined" }]);
	expect(() => check(validator, { names }, "args", BACKGROUND_CONTEXT)).toThrow(
		"args/names/1: expected string, got undefined",
	);
	expect(Object.hasOwn(names, 1)).toBe(false);
	expect(validator.check({ names: ["first", "second", "third"] })).toBe(true);
});

test("an unconstrained item accepts an empty position just as it accepts undefined", () => {
	const validator = validatorFor({ schema: arr(unknown()) }, BACKGROUND_CONTEXT);
	expect(validator.check(new Array(1))).toBe(validator.check([undefined]));
	expect(validator.check(new Array(1))).toBe(true);
	expect(validator.errors(new Array(1))).toEqual([]);
});

test("a closed schema reads inherited required fields without publishing them as own fields", () => {
	const validator = validatorFor({ schema: obj({ title: str(), tags: arr(str()) }) }, BACKGROUND_CONTEXT);
	const inherited = Object.assign(Object.create({ title: "shared" }), { tags: ["one"] });
	expect(validator.check(inherited)).toBe(true);
	expect(validator.errors(inherited)).toEqual([]);
	expect(Object.hasOwn(inherited, "title")).toBe(false);
	expect(validator.check(Object.assign(Object.create({ title: "shared" }), { tags: [], extra: true }))).toBe(false);
	expect(validator.check(Object.assign(Object.create({ title: 12 }), { tags: [] }))).toBe(false);
});

test("schema checks can read inherited array values while the data predicate requires owned values", () => {
	const slots = new Array(1);
	Object.setPrototypeOf(slots, Object.assign(Object.create(Array.prototype), { 0: "inherited" }));
	const validator = validatorFor({ schema: MessageSchema }, BACKGROUND_CONTEXT);
	const value = { namespace: "labels", key: "title", params: slots };
	expect(validator.check(value)).toBe(true);
	expect(isMessageData(value)).toBe(false);
	expect(Object.hasOwn(slots, 0)).toBe(false);
});

test("nested schema references retain the path of a missing array item", () => {
	const validator = validatorFor(
		{
			schema: {
				$id: "https://schemas.example/labels",
				type: "object",
				properties: { labels: { type: "array", items: { $ref: "#/$defs/label" } } },
				required: ["labels"],
				additionalProperties: false,
				$defs: { label: { type: "string" } },
			},
		},
		BACKGROUND_CONTEXT,
	);
	expect(validator.check({ labels: new Array(1) })).toBe(false);
	expect(validator.errors({ labels: new Array(1) })).toEqual([
		{ path: "/labels/0", message: "expected string, got undefined" },
	]);
});

test("empty positions precede later bad values in the diagnostic list", () => {
	const validator = validatorFor({ schema: arr(str()) }, BACKGROUND_CONTEXT);
	const values = [, 12, , "last"];
	expect(validator.errors(values)).toEqual([
		{ path: "/0", message: "expected string, got undefined" },
		{ path: "/1", message: "expected string, got integer" },
		{ path: "/2", message: "expected string, got undefined" },
	]);
	expect(() => check(validator, values, "args", BACKGROUND_CONTEXT)).toThrow("args/0: expected string, got undefined");
});

test("tuple positions and length failures keep one diagnostic per failure", () => {
	const tuple = validatorFor(
		{ schema: { type: "array", prefixItems: [{ type: "string" }], items: { type: "integer" } } },
		BACKGROUND_CONTEXT,
	);
	expect(tuple.errors([, 1, , "bad"])).toEqual([
		{ path: "/0", message: "expected string, got undefined" },
		{ path: "/2", message: "expected integer, got undefined" },
		{ path: "/3", message: "expected integer, got string" },
	]);
	const sized = validatorFor({ schema: { type: "array", items: { type: "string" }, minItems: 2 } }, BACKGROUND_CONTEXT);
	expect(sized.errors(new Array(1))).toEqual([
		{ path: "/0", message: "expected string, got undefined" },
		{ path: "", message: "expected at least 2 items" },
	]);
});

test("an array schema reports non-array inputs without attempting indexed reads", () => {
	const validator = validatorFor({ schema: arr(str()) }, BACKGROUND_CONTEXT);
	for (const value of [null, 2, "text", {}, new Uint8Array(1)]) {
		expect(validator.check(value)).toBe(false);
		expect(validator.errors(value)).toHaveLength(1);
		expect(validator.errors(value)[0].path).toBe("");
	}
});
