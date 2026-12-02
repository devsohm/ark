import { expect, test } from "vitest";
import {
	evolve,
	int,
	local,
	method,
	obj,
	queries,
	str,
	type Implementation,
	type NamedQuery,
} from "../src/contracts/index.ts";
import { currentMembers } from "../src/contracts/internal.ts";

const Item = obj({ id: int(), title: str() });

test("query names and schemas determine the contract fingerprint independently of declaration order", () => {
	const define = (members: ReturnType<typeof queries>) =>
		local("query-contracts.index", { version: 1, params: {}, members: { rows: members } });
	const first = define(queries(Item, { one: obj({ id: int() }), tagged: obj({ tag: str() }) }));
	const reordered = define(queries(Item, { tagged: obj({ tag: str() }), one: obj({ id: int() }) }));
	const changed = define(queries(Item, { one: obj({ id: str() }), tagged: obj({ tag: str() }) }));
	expect(first.fingerprint).toBe(reordered.fingerprint);
	expect(first.fingerprint).not.toBe(changed.fingerprint);
	const variant = currentMembers(first);
	expect([...variant.queries.get("rows")!.args.keys()]).toEqual(["one", "tagged"]);
	expect(variant.state.size).toBe(0);
});

test("evolution retains query declarations and refuses a second kind with their name", () => {
	const original = local("query-contracts.evolve", {
		version: 1,
		params: {},
		members: { rows: queries(Item, { one: obj({ id: int() }) }) },
	});
	const next = evolve(original, (editor) => editor.addMethod("clear", str(), str()));
	expect(currentMembers(next).queries).toBe(currentMembers(original).queries);
	expect(() => evolve(original, (editor) => editor.addState("rows", str()))).toThrow("already declared");
});

test("query arguments are snapshotted before items and remain independent of later caller edits", () => {
	const reads: string[] = [];
	const argument = obj({ id: int() });
	const marker = queries(Item, { one: argument });
	Object.defineProperty(marker, "args", {
		get() {
			reads.push("args");
			return { one: argument };
		},
	});
	Object.defineProperty(marker, "item", {
		get() {
			reads.push("item");
			return Item;
		},
	});
	const contract = local("query-contracts.capture", { version: 1, params: {}, members: { rows: marker } });
	expect(reads).toEqual(["args", "item"]);
	const snapshot = currentMembers(contract).queries.get("rows")!.args.get("one")!.normal;
	Object.defineProperty(argument.properties.id, "minimum", { value: 9, enumerable: true });
	expect(snapshot).toEqual({
		additionalProperties: false,
		properties: { id: { type: "integer" } },
		required: ["id"],
		type: "object",
	});
});

test("an implementation exposes query-specific argument and item types", () => {
	const contract = local("query-contracts.typed", {
		version: 1,
		params: {},
		members: { rows: queries(Item, { one: obj({ id: int() }) }), clear: method() },
	});
	const one: NamedQuery<{ id: number; title: string }, { id: number }> = {
		async page(args) {
			return { items: [{ id: args.id, title: "retained" }] };
		},
	};
	const implementation: Implementation<typeof contract> = { rows: { one }, clear: async () => null };
	expect(implementation.rows.one).toBe(one);
});
