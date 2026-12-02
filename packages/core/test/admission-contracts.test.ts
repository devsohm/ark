import { expect, expectTypeOf, test } from "vitest";
import { bytes, evolve, hostKind, int, local, obj, remote, str, type AdmittedOf } from "../src/contracts/index.ts";
import { contractData } from "../src/contracts/internal.ts";

const Owner = hostKind("admission");
const declaration = {
	version: 1,
	params: {},
	hostAddress: () => Owner(),
	state: { title: str() },
};

test("admission metadata has its own identity and owns the declared schema", () => {
	const schema = obj({ role: str() });
	const ordinary = remote("admission-contracts.document", declaration);
	const admitted = remote("admission-contracts.document", { ...declaration, admission: schema });
	const changed = remote("admission-contracts.document", { ...declaration, admission: obj({ role: int() }) });
	expect(admitted.fingerprint).toBe(ordinary.fingerprint);
	expect(changed.fingerprint).toBe(ordinary.fingerprint);
	const before = contractData(admitted).admission;
	expect(before?.fingerprint).not.toBe(contractData(changed).admission?.fingerprint);
	Object.defineProperty(schema.properties.role, "maxLength", { value: 2, enumerable: true });
	expect(before?.schema.normal).toEqual({
		type: "object",
		properties: { role: { type: "string" } },
		required: ["role"],
		additionalProperties: false,
	});
	expectTypeOf<AdmittedOf<typeof admitted>>().toEqualTypeOf<
		{ role: string } & { readonly granted: ReadonlySet<never> }
	>();
	expectTypeOf<AdmittedOf<typeof ordinary>>().toEqualTypeOf<never>();
});

test.each([bytes(), obj({ payload: bytes() })])("admission values cannot contain binary leaves: %j", (schema) => {
	expect(() => remote("admission-contracts.binary", { ...declaration, admission: schema })).toThrow(/JSON only/);
});

test("local declarations reject admission metadata", () => {
	const options = { version: 1, params: {}, members: { value: str() } };
	Object.defineProperty(options, "admission", { value: obj({ role: str() }), enumerable: true });
	expect(() => local("admission-contracts.local", options)).toThrow('unknown key "admission"');
});

test("evolution carries admission forward and replaces it independently of wire members", () => {
	const first = remote("admission-contracts.evolved", { ...declaration, admission: obj({ role: str() }) });
	const second = evolve(first, (editor) => editor.addState("count", int()));
	const third = evolve(second, (editor) => editor.admission(obj({ role: str(), revision: int() })));
	expect(contractData(second).admission).toBe(contractData(first).admission);
	expect(third.fingerprint).toBe(second.fingerprint);
	expect(contractData(third).admission?.fingerprint).not.toBe(contractData(second).admission?.fingerprint);
	expectTypeOf<AdmittedOf<typeof second>>().toEqualTypeOf<
		{ role: string } & { readonly granted: ReadonlySet<never> }
	>();
	expectTypeOf<AdmittedOf<typeof third>>().toEqualTypeOf<
		{ role: string; revision: number } & { readonly granted: ReadonlySet<never> }
	>();
	const gained = evolve(remote("admission-contracts.gained", declaration), (editor) =>
		editor.admission(obj({ enabled: int() })),
	);
	expect(contractData(gained).admission).toBeDefined();
	expectTypeOf<AdmittedOf<typeof gained>>().toEqualTypeOf<
		{ enabled: number } & { readonly granted: ReadonlySet<never> }
	>();
});
