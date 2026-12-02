import { expect, expectTypeOf, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import {
	local,
	remote,
	hostKind,
	method,
	obj,
	str,
	opt,
	int,
	bool,
	bytes,
	map,
	evolve,
	keyed,
	type Implementation,
} from "../src/contracts/index.ts";
import { contractData, checkAccepts, snapshotArguments } from "../src/contracts/internal.ts";
import type { Increment } from "../src/contracts/history.ts";
import {
	bindProvider,
	binds,
	checkArgs,
	checkParams,
	principalKey,
	canonicalJson,
	check,
	validatorFor,
	objectsErrorFromJson,
	waitingFor,
} from "../src/data/internal.ts";
import { ObjectsError } from "../src/data/index.ts";
import { compareText, prefixUpperBound, storedText } from "../src/store/text.ts";

it.each(["local", "remote"] as const)("captures a %s contract's version before validating and retaining it", (kind) => {
	let reads = 0;
	const Place = hostKind("captured.place");
	const contract =
		kind === "local"
			? local("captured.version", {
					get version() {
						return ++reads;
					},
					params: {},
					members: {},
				})
			: remote("captured.version", {
					get version() {
						return ++reads;
					},
					params: {},
					hostAddress: () => Place(),
					state: {},
				});
	expect(contract.version).toBe(2);
	expect(reads).toBe(2);
});

it("captures a remote contract's host-address callback before validating it", () => {
	let reads = 0;
	const Place = hostKind("captured.address");
	remote("captured.route", {
		version: 1,
		params: {},
		get hostAddress() {
			if (++reads > 2) throw new Error("Host address was read again");
			return () => Place();
		},
		state: {},
	});
	expect(reads).toBe(2);
});

it("checks reserved event names before reserved method names", () => {
	const Place = hostKind("reserved.place");
	expect(() =>
		remote("reserved.members", {
			version: 1,
			params: {},
			hostAddress: () => Place(),
			methods: { then: method(int()) },
			events: { retry: int() },
		}),
	).toThrow('reserved.members.events.retry: "retry" is reserved: a reference has it');
});

it("treats formats as annotations through references while retaining data constraints and schema metadata", () => {
	const schema = Object.assign(
		obj({
			addresses: { type: "array", items: { $ref: "#/$defs/address" } },
			literal: {
				type: "object",
				const: { format: "keep" },
				properties: { format: str() },
				required: ["format"],
				additionalProperties: false,
			},
		}),
		{ $defs: { address: { type: "string", format: "email", pattern: "^mail:" } } },
	);
	const original = JSON.stringify(schema);
	const contract = local("mail", { version: 1, params: {}, members: { send: method(schema) } });
	const bound = bindProvider(contract, {});
	const value = { addresses: ["mail:unformatted"], literal: { format: "keep" } };
	expect(checkArgs(bound, "send", value, 1, context).args).toBe(value);
	expect(() => checkArgs(bound, "send", { ...value, addresses: ["no-prefix"] }, 1, context)).toThrow();
	expect(() => checkArgs(bound, "send", { ...value, literal: {} }, 1, context)).toThrow();
	expect(JSON.stringify(schema)).toBe(original);
	expect(contractData(contract).versions[0].members.methods.get("send")!.args.normal).toMatchObject({
		$defs: { address: { format: "email" } },
	});
});

it("identifies optional parameters as an unsupported parameter declaration", () => {
	const message = "group.params.id: a param is a required str(), int(), bool() or oneOf(...) of strings";
	// @ts-expect-error Parameters are required.
	expect(() => hostKind("group", { id: opt(str()) })).toThrow(message);
	// @ts-expect-error Parameters are required.
	expect(() => local("group", { version: 1, params: { id: opt(str()) }, members: {} })).toThrow(message);
});

it("refuses defaulted identity fields in declarations and their types", () => {
	const Place = hostKind("default.place");
	// @ts-expect-error Identity parameters cannot declare defaults.
	expect(() => hostKind("default.string", { id: str({ default: "root" }) })).toThrow("a param is a required");
	// @ts-expect-error Identity parameters cannot declare defaults.
	expect(() => local("default.integer", { version: 1, params: { id: int({ default: 1 }) }, members: {} })).toThrow(
		"a param is a required",
	);
	expect(() =>
		remote("default.boolean", {
			version: 1,
			// @ts-expect-error Identity parameters cannot declare defaults.
			params: { id: bool({ default: true }) },
			hostAddress: () => Place(),
			state: {},
		}),
	).toThrow("a param is a required");
});

it("evolves keyed document schemas without mutating older versions and requires direct mappings", () => {
	const original = local("drafts", { version: 1, params: {}, members: { items: keyed(obj({ text: str() })) } });
	const current = evolve(original, (editor) =>
		editor.keyed("items", obj({ text: str(), revision: int() })).addKeyed("scratch", str()),
	);
	const last = evolve(current, (editor) => editor.removeKeyed("scratch"));
	expect(contractData(last).versions.map((version) => [...version.members.keyed.keys()])).toEqual([
		["items"],
		["items", "scratch"],
		["items"],
	]);
	expect(checkAccepts(last, { 1: { keyed: { items: (value) => ({ text: value.text }) } } }).versions).toEqual([
		{ version: 1, fingerprint: original.fingerprint },
	]);
	expect(contractData(original).versions).toHaveLength(1);
});

it("validates an old caller, maps directly to the current method, and maps its result back", () => {
	const Workspace = hostKind("workspace", { name: str() });
	const original = remote("counter", {
		version: 9,
		params: { workspace: str() },
		hostAddress: ({ workspace }) => Workspace({ name: workspace }),
		methods: { increment: method(obj({ amount: int() }), int()) },
	});
	const current = evolve(original, (e) =>
		e.args("increment", obj({ amount: int(), unit: str() })).result("increment", str()),
	);
	const bound = bindProvider(current, {
		9: {
			methods: {
				increment: {
					args: ({ amount }) => ({ amount, unit: "items" }),
					result: (value) => Number(value),
				},
			},
		},
	});
	const call = checkArgs(bound, "increment", { amount: 4 }, 9, context);
	expect([
		binds(bound, current.version, current.fingerprint),
		binds(bound, original.version, original.fingerprint),
		binds(bound, original.version, current.fingerprint),
		binds(bound, 8, original.fingerprint),
	]).toEqual([true, true, false, false]);
	expect(current.version).toBe(10);
	expectTypeOf<Increment<"999">>().toEqualTypeOf<"1000">();
	expectTypeOf<Parameters<Implementation<typeof current>["increment"]>[0]>().toEqualTypeOf<{
		amount: number;
		unit: string;
	}>();
	expect(call.kind).toBe("method");
	if (call.kind !== "method") throw new Error("Expected a mapped method");
	expect(call.args).toEqual({ amount: 4, unit: "items" });
	expect(call.result?.("12")).toBe(12);
	expect(() => checkArgs(bound, "increment", { amount: 4, unit: "items" }, 9, context)).toThrow(
		"args/unit: unknown field",
	);
	const params = { workspace: "a|b" };
	expect(checkParams(current, params, context)).toEqual({ params, key: "a\\|b" });
	expect(checkParams(current, params, context).params).toBe(params);
	expect(contractData(original).versions).toHaveLength(1);
});

it("captures one argument mapper for repeated remote method calls", () => {
	const Place = hostKind("binding.place");
	const echo = method(int());
	const original = remote("shared-mapper", {
		version: 1,
		params: {},
		hostAddress: () => Place(),
		methods: { echo },
	});
	const current = evolve(original, (editor) => editor.args("echo", str()));
	let reads = 0;
	const mapping = {
		get args() {
			const selected = ++reads;
			return (value: number) => `adapter-${selected}:${value}`;
		},
	};
	const bound = bindProvider(current, { 1: { methods: { echo: mapping } } });
	const checked = checkArgs(bound, "echo", 7, 1, context);
	// Validation reads the mapper twice; binding selects it once for this version's method.
	// Subsequent calls use that captured callback without reading the application getter again.
	expect(checked.args).toBe("adapter-3:7");
	expect(checkArgs(bound, "echo", 9, 1, context).args).toBe("adapter-3:9");
	expect(reads).toBe(3);
});

it("serializes protocol errors in wire field order without exposing local causes", () => {
	const error = new ObjectsError(
		{ code: "invalid", reason: "args", message: "Rejected input", details: { path: "/value" } },
		{ cause: new Error("Local cause") },
	);
	expect(JSON.stringify(error)).toBe(
		'{"code":"invalid","reason":"args","message":"Rejected input","details":{"path":"/value"}}',
	);
	expect(JSON.stringify(new ObjectsError({ code: "gone", message: "Ended" }))).toBe(
		'{"code":"gone","message":"Ended"}',
	);
});

it("keeps schema snapshots and rejects missing version mappings even for a repeated schema", () => {
	const schema = obj({ text: str() });
	const original = local("notes", { version: 1, params: {}, members: { save: method(schema), count: int() } });
	Object.assign(schema.properties.text, { minLength: 20 });
	expect(checkArgs(bindProvider(original, {}), "save", { text: "short" }, 1, context).args).toEqual({ text: "short" });
	const changed = evolve(original, (e) => e.state("count", int()));
	expect(() => checkAccepts(changed, { 1: {} } as never)).toThrow("notes accepts[1].state.count: missing mapping");
	expect(() => contractData({ ...original })).toThrow("not a declared contract");
	const payload = snapshotArguments(obj({ chunks: map(bytes({ max: 2 })) }), "upload");
	const validator = validatorFor(payload, context);
	expect(() => check(validator, { chunks: { "a/b~1": new Uint8Array(3) } }, "args", context)).toThrow(
		"args/chunks/a~1b~01: expected at most 2 bytes",
	);
});

it("preserves protocol error fields and bounded dependency messages", () => {
	const details = { operation: "open" };
	const error = objectsErrorFromJson({
		code: "unavailable",
		reason: "undeclared",
		message: "catalog missing",
		details,
	});
	expect(error.details).toBe(details);
	expect(JSON.parse(JSON.stringify(error))).toEqual({
		code: "unavailable",
		reason: "undeclared",
		message: "catalog missing",
		details,
	});
	for (const code of ["__proto__", "constructor"])
		expect(() => objectsErrorFromJson({ code, message: "bad" })).toThrow("unknown code");
	expect(waitingFor("panel", waitingFor("chat", error).error).error.message).toBe("waiting for panel: catalog missing");
	const prefixed = new ObjectsError({ code: "gone", message: "waiting for a response" });
	expect(waitingFor("panel", prefixed)).toMatchObject({
		kind: "waiting",
		error: { code: "unavailable", message: "waiting for panel: waiting for a response", cause: prefixed },
	});
	expect(
		waitingFor("x".repeat(600), new ObjectsError({ code: "gone", message: "y".repeat(600) })).error.message,
	).toHaveLength(500);
	const principal = { kind: "user", "2": "b", "10": "a" };
	expect(canonicalJson(principal, context)).toBe('{"10":"a","2":"b","kind":"user"}');
	expect(Reflect.apply(canonicalJson, undefined, [[undefined], context])).toBe("[]");
	expect(canonicalJson({ groups: ["writer", { z: [true, null, 4], a: [] }], kind: "user" }, context)).toBe(
		'{"groups":["writer",{"a":[],"z":[true,null,4]}],"kind":"user"}',
	);
	expect(principalKey(principal, context, (value) => value.kind)).toBe("user");
});

it("orders stored text by code point and constructs a bounded prefix range", () => {
	expect(["😀", "\uE000", "a"].sort(compareText)).toEqual(["a", "\uE000", "😀"]);
	expect(prefixUpperBound("a\u{10FFFF}")).toBe("b");
	expect(storedText("a\uD800", "path")).toBe("a�");
	expect(() => storedText("a\0b", "path")).toThrow("text may not contain NUL");
});

it("text bounds skip surrogate code points and equality consumes both complete strings", () => {
	expect(compareText("same😀", "same😀")).toBe(0);
	expect(compareText("prefix", "prefix/child")).toBeLessThan(0);
	expect(compareText("", "")).toBe(0);
	expect(prefixUpperBound("scope/\ud7ff")).toBe("scope/\ue000");
	expect(prefixUpperBound("\u{10ffff}")).toBeUndefined();
});
