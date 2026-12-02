import { expect, test } from "vitest";
import { local, evolve, keyed, str, int } from "../src/contracts/index.ts";
import { checkAccepts } from "../src/contracts/internal.ts";
test("a changed keyed value requires a callable mapping or an explicit refusal", () => {
	const old = local("owned.keyed-mapping", { version: 1, params: {}, members: { items: keyed(str()) } });
	const current = evolve(old, (e) => e.keyed("items", int()));
	expect(() => Reflect.apply(checkAccepts, undefined, [current, { 1: { keyed: { items: 17 } } }])).toThrow(
		'expected a function or "refuse"',
	);
	expect(checkAccepts(current, { 1: { keyed: { items: "refuse" } } }).versions).toEqual([
		{ version: 1, fingerprint: old.fingerprint },
	]);
});
