import { expect, test } from "vitest";
import { int, obj, opt, schemaFingerprint, str, type TSchema } from "../src/contracts/index.ts";

test("schema fingerprints ignore annotations, field order and the diagnostic label", () => {
	const first = obj({ size: int(), note: str() });
	const reordered = Object.assign(obj({ note: str(), size: int() }), { description: "A display label" });
	const before = structuredClone(reordered);
	expect(schemaFingerprint(reordered, "renamed")).toBe(schemaFingerprint(first, "original"));
	expect(reordered).toEqual(before);
});

test("schema fingerprints distinguish constraints, fields and optional values", () => {
	const schemas = [
		obj({ title: str() }),
		obj({ title: str({ max: 12 }) }),
		obj({ title: opt(str()) }),
		obj({ title: str({ default: "draft" }) }),
		obj({ heading: str() }),
	];
	expect(new Set(schemas.map((schema) => schemaFingerprint(schema, "entry"))).size).toBe(schemas.length);
	expect(schemaFingerprint(obj({ title: str() }), "entry")).toBe(schemaFingerprint(schemas[0]!, "entry"));
});

test("unsupported schema fingerprints report the caller's diagnostic label", () => {
	const unsupported = { type: "string", if: { type: "number" } } as unknown as TSchema;
	expect(() => schemaFingerprint(unsupported, "draft.title")).toThrow('draft.title: unsupported keyword "if"');
});
