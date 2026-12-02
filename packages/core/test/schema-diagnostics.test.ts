import Type from "typebox";
import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bytes, num, str } from "../src/contracts/index.ts";
import { snapshotSchema } from "../src/contracts/snapshot.ts";
import { check, validatorFor } from "../src/data/validator.ts";

test("schema diagnostics describe rejected arrays, finite fractions, nonfinite numbers and short byte arrays", () => {
	const string = validatorFor(snapshotSchema(str(), "text"), context);
	for (const value of [[], 1.5, NaN, Infinity]) expect(string.errors(value)[0]?.message).toContain("expected string");
	const byteSequence = validatorFor(snapshotSchema(bytes({ min: 2 }), "bytes"), context);
	expect(byteSequence.check(new Uint8Array(2))).toBe(true);
	expect(byteSequence.errors(new Uint8Array(1))[0]?.message).toContain("at least 2 bytes");
	expect(() => check(byteSequence, new Uint8Array(1), "args", context)).toThrow();
	for (const value of [null, [], "bytes"]) expect(byteSequence.errors(value)).not.toHaveLength(0);
	for (const schema of [
		num({ min: 2 }),
		num({ max: 2 }),
		Type.Number({ exclusiveMinimum: 2 }),
		Type.Number({ exclusiveMaximum: 2 }),
	])
		expect(validatorFor(snapshotSchema(schema, "number"), context).errors(2)).toBeDefined();
});

test("schema snapshots retain descriptions without adding them to the fingerprint form", () => {
	const snapshot = snapshotSchema(Type.String({ title: "Display", description: "A name", pattern: "^a" }), "text");
	expect(snapshot.schema).toMatchObject({ title: "Display", description: "A name" });
	expect(snapshot.normal).toEqual({ pattern: "^a", type: "string" });
	expect(validatorFor(snapshotSchema(str({ pattern: "^a" }), "pattern"), context).errors("b")[0]?.message).toContain(
		"match",
	);
});
