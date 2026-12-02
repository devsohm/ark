import { expect, expectTypeOf, test } from "vitest";
import {
	bytes,
	event,
	evolve,
	hostKind,
	type Implementation,
	int,
	keyed,
	local,
	memberNames,
	method,
	obj,
	queries,
	remote,
	str,
} from "../src/contracts/index.ts";

const declare = (definition: unknown): unknown => Reflect.apply(local, undefined, ["boundary", definition]);

test("member inspection keeps declaration order and follows the selected contract version", () => {
	const Address = hostKind("inspection.address"),
		initial = remote("inspection.remote", {
			version: 1,
			params: {},
			hostAddress: () => Address(),
			state: { title: str(), count: int() },
			methods: { save: method(), clear: method() },
			events: { saved: int(), cleared: int() },
		});
	const updated = evolve(initial, (e) => e.addState("active", int()).removeMethod("clear"));
	expect(memberNames(initial)).toEqual({
		state: ["title", "count"],
		methods: ["save", "clear"],
		events: ["saved", "cleared"],
	});
	expect(memberNames(updated)).toEqual({
		state: ["title", "count", "active"],
		methods: ["save"],
		events: ["saved", "cleared"],
	});
});

test("local member inspection omits keyed data and named queries", () => {
	const Catalog = local("inspection.local", {
		version: 1,
		params: {},
		members: {
			value: int(),
			rows: keyed(str()),
			search: queries(obj({ id: str() }), { all: obj({}) }),
			changed: event(int()),
			update: method(int()),
		},
	});
	expect(memberNames(Catalog)).toEqual({ state: ["value"], methods: ["update"], events: ["changed"] });
});

test("member inspection refuses handles that lost their declaration identity", () => {
	const Catalog = local("inspection.identity", { version: 1, params: {}, members: {} });
	expect(() => memberNames({ ...Catalog })).toThrow("not a declared contract");
});

test("declarations reject malformed schemas before exposing a contract", () => {
	const cyclic: { type: string; items?: object } = { type: "array" };
	cyclic.items = cyclic;
	const accessor = Object.defineProperty({}, "type", { enumerable: true, get: () => "string" });
	const hidden = Object.defineProperty({ type: "string" }, "extra", { value: true });
	for (const schema of [
		null,
		[],
		new Date(),
		{ type: "imaginary" },
		{ extra: true },
		{ anyOf: {} },
		{ properties: [] },
		{ required: [1] },
		{ enum: 1 },
		{ default: Number.NaN },
		{ type: "bytes", items: {} },
		{ type: "bytes", minLength: -1 },
		{ type: "bytes", maxLength: 1.5 },
		{ type: "string", [Symbol("hidden")]: true },
		accessor,
		hidden,
		cyclic,
	]) {
		expect(() => declare({ version: 1, params: {}, members: { value: schema } })).toThrow("boundary.members.value");
	}
	for (const version of [0, -1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
		expect(() => declare({ version, params: {}, members: {} })).toThrow("boundary.version");
	for (const definition of [null, [], {}, { version: 1, params: {}, members: {}, extra: true }])
		expect(() => declare(definition)).toThrow();
});

test("remote members reject misplaced declarations and conflicting signatures", () => {
	const Address = hostKind("boundary.address");
	for (const members of [
		{ state: { value: method() } },
		{ state: { value: keyed(str()) } },
		{ state: { value: event(str()) } },
		{ methods: { value: str() } },
		{ events: { value: method() } },
		{ events: { value: keyed(str()) } },
		{ events: { value: event(str()) } },
		{ events: { value: bytes() } },
		{ state: { value: str() }, methods: { value: method() } },
		{ variants: { view: {} } },
	])
		expect(() =>
			Reflect.apply(remote, undefined, [
				"boundary.remote",
				{
					version: 1,
					params: {},
					hostAddress: () => Address(),
					...members,
				},
			]),
		).toThrow();
	for (const hostAddress of [undefined, "address"])
		expect(() =>
			Reflect.apply(remote, undefined, [
				"boundary.remote",
				{
					version: 1,
					params: {},
					hostAddress,
				},
			]),
		).toThrow("boundary.remote.hostAddress");
});

test("local history edits preserve earlier handles and keep retired member kinds", () => {
	const initial = local("boundary.history", {
		version: 1,
		params: {},
		members: { text: str(), ping: method(), rows: keyed(str()), changed: event(str()) },
	});
	const original = initial.fingerprint;
	const edited = evolve(initial, (e) =>
		e
			.state("text", int())
			.keyed("rows", obj({ text: str() }))
			.addKeyed("scratch", str())
			.addEvent("saved", int())
			.removeEvent("changed")
			.removeKeyed("scratch")
			.addState("counter", int())
			.removeState("counter")
			.addMethod("save", str(), str())
			.removeMethod("ping"),
	);
	expect([initial.version, initial.fingerprint]).toEqual([1, original]);
	expect(edited.version).toBe(2);
	expect(edited.fingerprint).not.toBe(original);
	expect(() => evolve(edited, (e) => e.addState("ping", int()))).toThrow("its kind never changes");
	expect(() => evolve(edited, (e) => e.addState("changed", int()))).toThrow("its kind never changes");
	expect(() => evolve(initial, (e) => e.addState("text", str()))).toThrow("already declared");
	expect(() => evolve(initial, (e) => e.addKeyed("text", str()))).toThrow("already declared");
	expect(() => evolve(initial, (e) => e.addEvent("text", str()))).toThrow("already declared");
	expect(() =>
		evolve(initial, (e) => {
			Reflect.apply(e.removeEvent, e, ["missing"]);
			return e;
		}),
	).toThrow("no such event member");
	expect(() =>
		evolve(initial, (e) => {
			Reflect.apply(e.keyed, e, ["missing", str()]);
			return e;
		}),
	).toThrow("no such keyed member");
});

test("remote state and event edits preserve the original contract", () => {
	const Address = hostKind("edited.address"),
		initial = remote("edited.remote", {
			version: 1,
			params: {},
			hostAddress: () => Address(),
			state: { count: int() },
		});
	const fingerprint = initial.fingerprint;
	const next = evolve(initial, (editor) => editor.state("count", obj({ total: int() })).addEvent("saved", str()));
	const declared = remote("edited.remote", {
		version: 2,
		params: {},
		hostAddress: () => Address(),
		state: { count: obj({ total: int() }) },
		events: { saved: str() },
	});
	expect(next.fingerprint).toBe(declared.fingerprint);
	expect(next.version).toBe(2);
	expect(initial.version).toBe(1);
	expect(initial.fingerprint).toBe(fingerprint);
	expectTypeOf<Implementation<typeof next>["count"]["value"]>().toEqualTypeOf<{ total: number }>();
});

test("invalid remote edits do not alter the contract", () => {
	const Address = hostKind("invalid-edit.address");
	const initial = remote("invalid-edit.remote", {
		version: 1,
		params: {},
		hostAddress: () => Address(),
		state: { count: int() },
		events: { changed: str() },
	});
	const fingerprint = initial.fingerprint;
	for (const [operation, args, message] of [
		["state", ["missing", int()], "no such state member"],
		["removeState", ["missing"], "no such state member"],
		["event", ["missing", str()], "no such event member"],
		["addEvent", ["count", str()], "already declared"],
	] as const) {
		expect(() =>
			evolve(initial, (editor) => {
				Reflect.apply(editor[operation], editor, args);
				return editor;
			}),
		).toThrow(message);
		expect(initial.fingerprint).toBe(fingerprint);
		expect(initial.version).toBe(1);
	}
});

test("local edits reject missing keyed members and missing methods", () => {
	const initial = local("invalid-edit.local", {
		version: 1,
		params: {},
		members: { count: int(), documents: keyed(str()), save: method() },
	});
	for (const [operation, args, message] of [
		["removeKeyed", ["missing"], "no such keyed member"],
		["method", ["missing", int(), str()], 'no method "missing"'],
		["removeMethod", ["missing"], 'no method "missing"'],
	] as const)
		expect(() =>
			evolve(initial, (editor) => {
				Reflect.apply(editor[operation], editor, args);
				return editor;
			}),
		).toThrow(message);
});

test("an edit callback must return the editor whose changes it declares", () => {
	const initial = local("invalid-edit.return", { version: 1, params: {}, members: { count: int() } });
	const fingerprint = initial.fingerprint;
	for (const result of [undefined, {}])
		expect(() => Reflect.apply(evolve, undefined, [initial, () => result])).toThrow(
			"must return the editor it was given",
		);
	expect(initial.fingerprint).toBe(fingerprint);
	expect(initial.version).toBe(1);
});
