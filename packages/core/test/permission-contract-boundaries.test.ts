import { expect, it } from "vitest";
import { bytes, evolve, grantable, hostKind, local, obj, queries, remote, str } from "../src/contracts/index.ts";

const address = hostKind("permissions.server");
const label = { namespace: "permissions", key: "edit", params: [] };
const declaration = { version: 1, params: {}, hostAddress: address };

it("checks permission labels and reserves permission names at declaration", () => {
	const sparse = Array(1);
	const malformed: unknown[] = [
		null,
		undefined,
		[],
		new Uint8Array(),
		{},
		{ ...label, namespace: 3 },
		{ ...label, key: false },
		{ ...label, params: "text" },
		{ ...label, params: [NaN] },
		{ ...label, params: [undefined] },
		{ ...label, params: [new Date()] },
		{ ...label, params: sparse },
		{ ...label, extra: true },
		{
			get namespace() {
				throw new Error("A label getter must not run");
			},
			key: "edit",
			params: [],
		},
	];
	for (const value of malformed)
		expect(() =>
			Reflect.apply(remote, undefined, ["permissions.invalid-label", { ...declaration, flags: { edit: value } }]),
		).toThrow(/label as a message/);
	expect(() => remote("permissions.reserved", { ...declaration, flags: { state: label } })).toThrow(/reserved/);
	expect(() =>
		Reflect.apply(remote, undefined, [
			"permissions.overlap",
			{ ...declaration, state: { edit: str() }, flags: { edit: label } },
		]),
	).toThrow(/a member or a flag/);
	expect(() =>
		Reflect.apply(remote, undefined, ["permissions.scalar-admission", { ...declaration, admission: str() }]),
	).toThrow(/admission's data is an obj/);
	expect(() => remote("permissions.owned-field", { ...declaration, admission: obj({ granted: str() }) })).toThrow(
		/admitted data has no field/,
	);
	expect(() => local("permissions.local", { version: 1, params: {}, members: { value: grantable(str()) } })).toThrow(
		/only a remote/,
	);
	expect(() =>
		local("permissions.binary-query", {
			version: 1,
			params: {},
			members: { rows: queries(str(), { all: obj({ value: bytes() }) }) },
		}),
	).toThrow(/query's arguments are JSON only/);
	expect(() =>
		remote("permissions.label-values", {
			...declaration,
			flags: { edit: { ...label, params: [null, true, false, "file", 2] } },
		}),
	).not.toThrow();
});

it("keeps a member's permission policy stable across its history", () => {
	const plain = remote("permissions.plain", { ...declaration, state: { value: str() } });
	const protectedValue = remote("permissions.protected", { ...declaration, state: { value: grantable(str()) } });
	expect(() => evolve(plain, (edit) => edit.removeState("value").addState("value", grantable(str())))).toThrow(
		/grantable never changes/,
	);
	expect(() => evolve(protectedValue, (edit) => edit.removeState("value").addState("value", str()))).toThrow(
		/grantable never changes/,
	);
	expect(() => evolve(protectedValue, (edit) => edit.state("value", str()))).not.toThrow();
	const flagged = remote("permissions.flagged", { ...declaration, flags: { edit: label } });
	expect(() => evolve(flagged, (edit) => edit.addState("edit", str()))).toThrow(/already declared/);
	expect(() =>
		evolve(plain, (edit) => {
			Reflect.apply(Reflect.get(edit, "addKeyed"), edit, ["rows", str()]);
			return edit;
		}),
	).toThrow(/keyed members are only/);
	expect(() =>
		evolve(plain, (edit) => {
			Reflect.apply(edit.addMethod, edit, ["save", grantable(str())]);
			return edit;
		}),
	).toThrow(/expected grantable\(method/);
	const own = local("permissions.owned", { version: 1, params: {}, members: { value: str() } });
	expect(() => evolve(own, (edit) => edit.addState("extra", grantable(str())))).toThrow(/only a remote/);
	expect(() =>
		evolve(own, (edit) => {
			Reflect.apply(Reflect.get(edit, "admission"), edit, [obj({})]);
			return edit;
		}),
	).toThrow(/only a remote/);
});
