import { expect, test } from "vitest";
import { event, evolve, hostKind, int, keyed, local, method, str } from "../src/contracts/index.ts";
import { checkAccepts } from "../src/contracts/internal.ts";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bindProvider, checkArgs } from "../src/data/args.ts";

const original = local("adapter.boundary", {
	version: 1,
	params: {},
	members: {
		title: str(),
		removed: str(),
		count: method(int(), int()),
		old: method(int()),
		items: keyed(str()),
		changed: event(int()),
	},
});
const current = evolve(original, (editor) =>
	editor
		.state("title", int())
		.removeState("removed")
		.args("count", str())
		.removeMethod("old")
		.removeKeyed("items")
		.event("changed", str()),
);
function mappings() {
	return {
		state: { title: (value: number) => String(value), removed: "refuse" },
		methods: { count: { args: (value: number) => String(value) }, old: "refuse" },
		keyed: { items: "refuse" },
		events: { changed: "refuse" },
	};
}
function accept(value: unknown) {
	return Reflect.apply(checkAccepts, undefined, [current, value]);
}

test("a complete direct adapter accepts its original version, including removed methods and keyed state", () => {
	expect(accept({ 1: mappings() })).toEqual({ versions: [{ version: 1, fingerprint: original.fingerprint }] });
});

test.each([
	{ name: "current", version: 2 },
	{ name: "unknown", version: 99 },
])("an adapter cannot declare the $name version", ({ version }) => {
	expect(() => accept({ [version]: mappings() })).toThrow("not an older version");
});

test.each([
	{
		name: "extra state",
		change: { state: { ...mappings().state, extra: () => 1 } },
		error: "extra: unnecessary mapping",
	},
	{
		name: "changed state",
		change: { state: { ...mappings().state, title: "refuse" } },
		error: "title: expected a function",
	},
	{
		name: "removed state",
		change: { state: { ...mappings().state, removed: 3 } },
		error: 'removed: expected a function or "refuse"',
	},
	{
		name: "replacement method",
		change: { methods: { ...mappings().methods, old: { call: 3 } } },
		error: 'old: expected { call } or "refuse"',
	},
	{
		name: "unneeded result",
		change: { methods: { ...mappings().methods, count: { args: () => "1", result: () => 1 } } },
		error: "result: unnecessary mapping",
	},
	{ name: "missing args", change: { methods: { ...mappings().methods, count: {} } }, error: "args: missing mapping" },
	{
		name: "nonfunction args",
		change: { methods: { ...mappings().methods, count: { args: 3 } } },
		error: "args: expected a function",
	},
	{ name: "nonfunction event", change: { events: { changed: 3 } }, error: 'changed: expected a function or "refuse"' },
])("adapter admission rejects $name before binding", ({ change, error }) => {
	expect(() => accept({ 1: { ...mappings(), ...change } })).toThrow(error);
	expect(accept({ 1: mappings() }).versions).toHaveLength(1);
});

test("the anonymous-client host kind is reserved", () => {
	expect(() => hostKind("client")).toThrow("reserved for hosts without an address");
	expect(hostKind("client.data")()).toEqual({ kind: "client.data", key: "client.data", params: {} });
});

test("one accepted version binds its method adapters from one table snapshot", () => {
	const old = local("adapter.table-snapshot", {
		version: 1,
		params: {},
		members: { first: method(int(), str()), second: method(int(), str()) },
	});
	const current = evolve(old, (editor) => editor.args("first", str()).args("second", str()));
	let reads = 0;
	const accepts = {
		1: {
			get methods() {
				const revision = ++reads;
				return { first: { args: () => String(revision) }, second: { args: () => String(revision) } };
			},
		},
	};
	const provider = bindProvider(current, accepts);
	const first = checkArgs(provider, "first", 1, 1, context),
		second = checkArgs(provider, "second", 1, 1, context);
	expect(first.kind).toBe("method");
	expect(second.kind).toBe("method");
	expect(first.args).toBe(second.args);
	expect(typeof first.args).toBe("string");
});

test("accepted removed methods can use a full-call replacement without argument mappings", async () => {
	const before = local("adapter.full-call", {
		version: 1,
		params: {},
		members: { keep: str(), run: method(int(), str()) },
	});
	const after = evolve(before, (e) => e.removeMethod("run"));
	const call = async (value: unknown) => `replaced ${value}`;
	const accepts = { 1: { methods: { run: { call } } } };
	expect(Reflect.apply(checkAccepts, undefined, [after, accepts]).versions).toHaveLength(1);
	const provider = Reflect.apply(bindProvider, undefined, [after, accepts]);
	const checked = checkArgs(provider, "run", 4, 1, context);
	expect(checked.kind).toBe("call");
	if (checked.kind === "call") expect(await checked.call(checked.args, context)).toBe("replaced 4");
	for (const mapping of [
		{ call, args: () => 1 },
		{ call, result: () => 1 },
	])
		expect(() => Reflect.apply(checkAccepts, undefined, [after, { 1: { methods: { run: mapping } } }])).toThrow(
			"expected { call }",
		);
	expect(() => accept({ 1: { ...mappings(), keyed: { items: () => 1 } } })).toThrow('expected "refuse"');
});

test("keyed contracts require refusal when an accepted version changes its address kind", () => {
	const First = hostKind("adapter.first"),
		Second = hostKind("adapter.second");
	const before = local("adapter.address-change", { version: 1, params: {}, members: { items: keyed(str(), First) } });
	const after = evolve(before, (e) => e.keyed("items", str(), Second));
	expect(() => Reflect.apply(checkAccepts, undefined, [after, { 1: { keyed: { items: () => 1 } } }])).toThrow(
		"its key kind changed",
	);
	expect(Reflect.apply(checkAccepts, undefined, [after, { 1: { keyed: { items: "refuse" } } }]).versions).toHaveLength(
		1,
	);
});

test("unkeyed keyed members preserve the ordinary string key when a version changes", () => {
	const first = local("adapter.string-keys", { version: 1, params: {}, members: { items: keyed(str()) } });
	const next = evolve(first, (e) => e.keyed("items", int()));
	expect(
		Reflect.apply(checkAccepts, undefined, [next, { 1: { keyed: { items: (v: number) => String(v) } } }]).versions,
	).toHaveLength(1);
});

test("an unchanged keyed declaration needs no adapter when a later version adds state", () => {
	const first = local("adapter.unchanged-keyed", { version: 1, params: {}, members: { items: keyed(str()) } });
	const next = evolve(first, (e) => e.addState("later", int()));
	expect(Reflect.apply(checkAccepts, undefined, [next, { 1: {} }]).versions).toHaveLength(1);
});
