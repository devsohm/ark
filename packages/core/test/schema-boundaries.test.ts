import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";

import { int } from "@ark/core/contracts/schema";
import { local } from "@ark/core/contracts/declare";
import { map } from "@ark/core/contracts/schema";
import { method } from "@ark/core/contracts/schema";
import { obj } from "@ark/core/contracts/schema";
import { opt } from "@ark/core/contracts/schema";
import { str } from "@ark/core/contracts/schema";
import { union } from "@ark/core/contracts/schema";
import { bindProvider, checkArgs } from "../src/data/args.ts";
import { snapshotSchema } from "../src/contracts/snapshot.ts";
import { Type, type TSchema } from "typebox";

it.each([
	{ name: "null type", schema: str(), valid: "ok", invalid: null, error: /expected string, got null/ },
	{ name: "byte type", schema: int(), valid: 2, invalid: new Uint8Array([1]), error: /expected integer, got bytes/ },
	{ name: "non-finite number", schema: int(), valid: 2, invalid: Number.NaN, error: /expected integer, got NaN/ },
	{
		name: "minimum array length",
		schema: Type.Array(Type.Integer(), { minItems: 2 }),
		valid: [1, 2],
		invalid: [1],
		error: /expected at least 2 items/,
	},
	{
		name: "maximum array length",
		schema: Type.Array(Type.Integer(), { maxItems: 1 }),
		valid: [1],
		invalid: [1, 2],
		error: /expected at most 1 items/,
	},
	{
		name: "minimum property count",
		schema: Type.Object({ a: Type.Optional(Type.String()) }, { minProperties: 1, additionalProperties: false }),
		valid: { a: "present" },
		invalid: {},
		error: /expected at least 1 properties/,
	},
	{
		name: "maximum property count",
		schema: Type.Object(
			{ a: Type.Optional(Type.String()), b: Type.Optional(Type.String()) },
			{ maxProperties: 1, additionalProperties: false },
		),
		valid: { a: "present" },
		invalid: { a: "first", b: "second" },
		error: /expected at most 1 properties/,
	},
	{
		name: "numeric multiple",
		schema: Type.Number({ multipleOf: 3 }),
		valid: 6,
		invalid: 7,
		error: /expected a multiple of 3/,
	},
	{
		name: "unique array items",
		schema: Type.Array(Type.String(), { uniqueItems: true }),
		valid: ["a", "b"],
		invalid: ["a", "a"],
		error: /expected unique items/,
	},
	{
		name: "bounded enum diagnostic",
		schema: { enum: Array.from({ length: 23 }, (_, value) => value) },
		valid: 7,
		invalid: 99,
		error: /expected one of \[.*\.\.\. and 3 more\]/,
	},
	{
		name: "tuple item type",
		schema: Type.Tuple([Type.String(), Type.Integer()]),
		valid: ["a", 7],
		invalid: ["a", "seven"],
		error: /expected integer, got string/,
	},
] satisfies { name: string; schema: TSchema; valid: unknown; invalid: unknown; error: RegExp }[])(
	"method constraints accept valid values and diagnose $name at the argument boundary",
	({ schema, valid, invalid, error }) => {
		const contract = local("constraint-errors", {
			version: 1,
			params: {},
			members: { write: method(obj({ value: schema })) },
		});
		const provider = bindProvider(contract, {});
		const input = { value: valid };
		expect(checkArgs(provider, "write", input, 1, context).args).toEqual(input);
		expect(() => checkArgs(provider, "write", { value: invalid }, 1, context)).toThrow(error);
	},
);

it("schema enums have a stable canonical order without reordering arrays inside their values", () => {
	const source = { enum: [{ z: [3, 2], a: 1 }, false, "x", 1, { a: 1, z: [3, 2] }] };
	const snapshot = snapshotSchema(source, "enum");
	const expected = { enum: ["x", 1, false, { a: 1, z: [3, 2] }, { a: 1, z: [3, 2] }] };
	expect(snapshot.normal).toEqual(expected);
	expect(snapshot.schema).toEqual(expected);
	expect(source.enum[0]).toEqual({ z: [3, 2], a: 1 });
	expect(source.enum[1]).toBe(false);
});

it("method argument records must explicitly reject additional properties", () => {
	expect(() =>
		local("open-arguments", {
			version: 1,
			params: {},
			members: { write: method({ type: "object", properties: { name: str() } }) },
		}),
	).toThrow("argument objects must be closed");
});

it("rejects hidden executable schema properties at their own path", () => {
	const schema = Object.defineProperty({ type: "string" }, "~refine", { value: [{ check: () => true }] });
	expect(() => local("hidden", { version: 1, params: {}, members: { value: schema } })).toThrow(
		"hidden.members.value.~refine: non-enumerable keys are not supported",
	);
});

it("rejects bytes as records at the argument boundary and reports their own path", () => {
	const inputs = [
		{ schema: obj({}), path: "", wrap: (bytes: Uint8Array) => bytes },
		{ schema: obj({ label: str() }), path: "", wrap: (bytes: Uint8Array) => bytes },
		{ schema: map(str()), path: "", wrap: (bytes: Uint8Array) => bytes },
		{ schema: union([obj({ label: str() }), obj({ count: int() })]), path: "", wrap: (bytes: Uint8Array) => bytes },
		{ schema: obj({ data: obj({}) }), path: "/data", wrap: (bytes: Uint8Array) => ({ data: bytes }) },
	];
	for (const { schema, path, wrap } of inputs) {
		const contract = local("records", { version: 1, params: {}, members: { write: method(schema) } });
		const bound = bindProvider(contract, {});
		for (const length of [0, 1, 2]) {
			expect(() => checkArgs(bound, "write", wrap(new Uint8Array(length)), 1, context)).toThrow(
				`args${path}: expected object, got bytes`,
			);
		}
	}
});

it("resolves fragment references in their schema resource and refuses a missing target", () => {
	for (const named of [false, true]) {
		const schema = {
			type: "object",
			properties: { value: { $ref: "#/$defs/count" } },
			required: ["value"],
			additionalProperties: false,
			$defs: { count: { type: "integer" } },
			...(named ? { $id: "urn:settings" } : {}),
		};
		const contract = local("reference", { version: 1, params: {}, members: { write: method(schema) } });
		const bound = bindProvider(contract, {});
		expect(() => checkArgs(bound, "write", { value: 1 }, 1, context)).not.toThrow();
		expect(() => checkArgs(bound, "write", { value: "bad" }, 1, context)).toThrow("expected integer, got string");
	}
	const invalid = local("invalid", {
		version: 1,
		params: {},
		members: {
			write: method(obj({ value: { $defs: { count: { type: "integer" } }, $ref: "#/$defs/count" } })),
		},
	});
	expect(() => checkArgs(bindProvider(invalid, {}), "write", { value: 1 }, 1, context)).toThrow(
		"Unresolved $ref #/$defs/count in https://json-schema.invalid/root.json",
	);
});

it("resolves fragment references through object properties and array items", () => {
	const shapes = [
		{
			properties: { base: { type: "integer" }, copy: { $ref: "#/properties/base" } },
			valid: { base: 1, copy: 2 },
			invalid: { base: 1, copy: "bad" },
		},
		{
			properties: {
				base: {
					type: "array",
					items: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
				},
				copy: { $ref: "#/properties/base/items/properties/text" },
			},
			valid: { base: [], copy: "ok" },
			invalid: { base: [], copy: 2 },
		},
		{
			properties: { "~x/y": { type: "string" }, copy: { $ref: "#/properties/~0x~1y" } },
			valid: { "~x/y": "ok", copy: "yes" },
			invalid: { "~x/y": "ok", copy: 2 },
		},
	];
	for (const { properties, valid, invalid } of shapes) {
		for (const named of [false, true]) {
			const contract = local("fragments", {
				version: 1,
				params: {},
				members: {
					write: method({
						type: "object",
						properties,
						additionalProperties: false,
						...(named ? { $id: "urn:fragments" } : {}),
					}),
				},
			});
			const bound = bindProvider(contract, {});
			expect(() => checkArgs(bound, "write", valid, 1, context)).not.toThrow();
			expect(() => checkArgs(bound, "write", invalid, 1, context)).toThrow("args/copy: expected");
		}
	}
});

it("reports an invalid union through nested references without losing its schema", () => {
	const contract = local("nested", {
		version: 1,
		params: {},
		members: {
			write: method({
				type: "object",
				$defs: {
					choice: { anyOf: [{ type: "number" }, { type: "boolean" }] },
					container: {
						type: "object",
						properties: { nested: { $ref: "#/$defs/choice" } },
						required: ["nested"],
						additionalProperties: false,
					},
				},
				properties: { value: { $ref: "#/$defs/container" } },
				required: ["value"],
				additionalProperties: false,
			}),
		},
	});
	const bound = bindProvider(contract, {});
	expect(() => checkArgs(bound, "write", { value: { nested: {} } }, 1, context)).toThrow(
		"args/value/nested: expected number, got object",
	);
	expect(() => checkArgs(bound, "write", { value: { nested: 2 } }, 1, context)).not.toThrow();
	const choose = local("choose", {
		version: 1,
		params: {},
		members: {
			write: method({
				type: "object",
				$defs: {
					left: { type: "object", properties: { x: { type: "string" } }, required: ["x"], additionalProperties: false },
					right: {
						type: "object",
						properties: { y: { type: "integer" } },
						required: ["y"],
						additionalProperties: false,
					},
				},
				properties: { value: { anyOf: [{ $ref: "#/$defs/left" }, { $ref: "#/$defs/right" }] } },
				required: ["value"],
				additionalProperties: false,
			}),
		},
	});
	expect(() => checkArgs(bindProvider(choose, {}), "write", { value: { y: "bad" } }, 1, context)).toThrow(
		"args/value/y: expected integer, got string",
	);
});

it("refuses optional schemas outside properties while retaining optional object fields", () => {
	expect(() => local("optional", { version: 1, params: {}, members: { invalid: opt(str()) } })).toThrow(
		"expected a schema",
	);
	expect(() =>
		local("valid", { version: 1, params: {}, members: { send: method(obj({ label: opt(str()) })) } }),
	).not.toThrow();
});
