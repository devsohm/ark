import { expect, test } from "vitest";
import { hostKind, int, local, num } from "../src/contracts/index.ts";

test("identity declarations accept integer fields and reject continuous numeric schemas", () => {
	expect(() => hostKind("counter", { count: int() })).not.toThrow();
	// @ts-expect-error Identity fields cannot be continuous numbers.
	expect(() => hostKind("measurement", { value: num() })).toThrow(
		"measurement.params.value: a param is a required str(), int(), bool() or oneOf(...) of strings",
	);
	// @ts-expect-error Identity fields cannot be continuous numbers.
	expect(() => local("measurement", { version: 1, params: { value: num() }, members: {} })).toThrow(
		"measurement.params.value: a param is a required str(), int(), bool() or oneOf(...) of strings",
	);
});
