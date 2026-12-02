import { expect, test } from "vitest";
import type { Tool, ToolCall } from "../src/types.ts";
import { validateToolArguments } from "../src/utils/validation.ts";

function tool(value: Tool["parameters"]): Tool {
	return {
		name: "tuple-input",
		description: "Accept a structured input",
		parameters: { type: "object", required: ["value"], properties: { value } },
	};
}
function call(value: ToolCall["arguments"][string]): ToolCall {
	return { type: "toolCall", id: "tuple-argument", name: "tuple-input", arguments: { value } };
}

test.each([
	{ value: ["7.8", "TRUE"], expected: [7, true] },
	{ value: ["7.8", "TRUE", "tail"], expected: [7, true, "tail"] },
	{ value: [], expected: [] },
])("legacy tuple items convert declared positions and preserve the caller's $value", ({ value, expected }) => {
	const input = call(value),
		original = structuredClone(input);
	const read = tool({ type: "array", items: [{ type: "integer" }, { type: "boolean" }] });
	expect(validateToolArguments(read, input)).toEqual({ value: expected });
	expect(input).toEqual(original);
});

test.each(["anyOf", "oneOf"] as const)(
	"a primitive conversion can select a declared %s alternative after structural conversion",
	(keyword) => {
		const read = tool({ [keyword]: [{ type: ["boolean", "null"] }, { type: "array", items: { type: "object" } }] });
		const input = call("false");
		expect(validateToolArguments(read, input)).toEqual({ value: false });
		expect(input.arguments).toEqual({ value: "false" });
	},
);

test.each(["items", "prefixItems"] as const)(
	"invalid %s tuple entries are reported without rejecting an allowed trailing value",
	(keyword) => {
		const read = tool({ type: "array", [keyword]: [{ type: "integer" }, { type: "boolean" }] });
		const input = call(["not an integer", "not a boolean", "allowed tail"]);
		const before = structuredClone(input);
		expect(() => validateToolArguments(read, input)).toThrow("expected integer, got string");
		expect(() => validateToolArguments(read, input)).toThrow("expected boolean, got string");
		expect(input).toEqual(before);
		expect(validateToolArguments(read, call([4, true, "allowed tail"]))).toEqual({ value: [4, true, "allowed tail"] });
	},
);

test("a conditional schema without an else branch still reports independent constraints", () => {
	const read = tool({
		type: "object",
		required: ["amount"],
		properties: { amount: { type: "integer", minimum: 2 }, mode: { type: "string" } },
		if: { properties: { mode: { const: "strict" } }, required: ["mode"] },
		then: { required: ["proof"] },
	});
	const input = call({ mode: "ordinary", amount: 1 });
	expect(() => validateToolArguments(read, input)).toThrow("value.amount: expected >= 2");
	expect(input.arguments).toEqual({ value: { mode: "ordinary", amount: 1 } });
	expect(validateToolArguments(read, call({ mode: "ordinary", amount: "3" }))).toEqual({
		value: { mode: "ordinary", amount: 3 },
	});
});
