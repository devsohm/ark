import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { evolve, hostKind, int, local, method, obj, queries, remote } from "../src/contracts/index.ts";
import { bindProvider, checkArgs } from "../src/data/internal.ts";
import { sanitizeOutput } from "../src/output.ts";

test("dispatch rejects an unavailable version, absent method and an explicitly refused older method", () => {
	const before = local("dispatch.boundary", { version: 1, params: {}, members: { count: method(int(), int()) } });
	const current = evolve(before, (editor) => editor.removeMethod("count"));
	const provider = bindProvider(current, { 1: { methods: { count: "refuse" } } });
	expect(() => checkArgs(provider, "count", 1, 9, context)).toThrow(
		expect.objectContaining({ code: "contract_mismatch" }),
	);
	expect(() => checkArgs(provider, "absent", 1, current.version, context)).toThrow('has no method "absent"');
	expect(() => checkArgs(provider, "count", 1, before.version, context)).toThrow('refuses "count"');
});

test.each([true, false])("boolean parameter schema %s is rejected before declaring a host identity", (schema) => {
	expect(() => Reflect.apply(hostKind, undefined, ["invalid.params", { id: schema }])).toThrow("a param is a required");
});

test("a query declaration cannot be placed in a remote state section", () => {
	const Place = hostKind("query.place");
	expect(() =>
		Reflect.apply(remote, undefined, [
			"query.remote",
			{
				version: 1,
				params: {},
				hostAddress: () => Place(),
				state: { find: queries(obj({ count: int() }), { all: obj({}) }) },
			},
		]),
	).toThrow("queries members are only in local contracts");
});

test("output sanitization removes CSI controls with intermediate bytes", () => {
	for (const code of ["\x1b[1 q", '\x1b[0;2"q', "\x1b[2$z"])
		expect(sanitizeOutput(`before${code}after`)).toBe("beforeafter");
	expect(sanitizeOutput("before\x1b[2 after")).toBe("beforefter");
});
