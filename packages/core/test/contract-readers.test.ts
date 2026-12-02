import type { JsonValue } from "../src/json.ts";
import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bool, evolve, grantable, hostKind, int, local, method, remote, str } from "../src/contracts/index.ts";
import {
	contractData,
	currentMembers,
	currentVersion,
	grantedMembers,
	grantIndexes,
	memberOrder,
	versionAt,
} from "../src/contracts/contract.ts";
import { kindParams } from "../src/contracts/host-kind.ts";
import { joinKey } from "../src/contracts/params.ts";
import { checkAddress, checkParams, identityKey } from "../src/data/params.ts";

test("contract readers preserve version ordering and cache granted member views", () => {
	const Address = hostKind("contract.reader");
	const first = remote("reader", {
		version: 1,
		params: {},
		hostAddress: Address,
		state: { z: str(), a: grantable(int()) },
		methods: { run: grantable(method()) },
		events: { update: grantable(str()) },
	});
	const contract = evolve(first, (e) => e.state("z", int()));
	const version = currentVersion(contract),
		members = currentMembers(contract);
	expect(contractData(contract).versions).toHaveLength(2);
	expect(versionAt(contract, first.version)?.version).toBe(1);
	expect(versionAt(contract, 99)).toBeUndefined();
	expect(memberOrder(members)).toEqual({ state: ["a", "z"], methods: ["run"], events: ["update"] });
	expect(memberOrder(members)).toBe(memberOrder(members));
	const none = new Set<string>(),
		grants = new Set(["a", "run"]);
	const filtered = grantedMembers(version, grants);
	expect([...filtered.state.keys()].sort()).toEqual(["a", "z"]);
	expect(filtered.methods.has("run")).toBe(true);
	expect(filtered.events.has("update")).toBe(false);
	expect(grantedMembers(version, grants)).toBe(filtered);
	expect(grantedMembers(version, new Set(["run", "a"]))).toBe(filtered);
	expect([...grantedMembers(version, none).state.keys()]).toEqual(["z"]);
	expect(grantIndexes(version, none)).toEqual([]);
	expect(grantIndexes(version, new Set(["a", "unknown"]))).toEqual([version.grants.indexOf("a")]);
	const plain = local("plain.reader", { version: 1, params: {}, members: { value: str() } }),
		plainVersion = currentVersion(plain);
	expect(grantedMembers(plainVersion, grants)).toBe(plainVersion.members);
	expect(memberOrder(plainVersion.members)).toEqual({ state: ["value"], methods: [], events: [] });
	expect(memberOrder(plainVersion.members)).toBe(memberOrder(plainVersion.members));
});

test("parameter checks validate identity fields and keep local and remote keys distinct", () => {
	const Kind = hostKind("reader.place", { id: str(), enabled: bool(), n: int() });
	const localContract = local("params.reader", { version: 1, params: { id: str() }, members: {} });
	const remoteContract = remote("remote.reader", {
		version: 1,
		params: { id: str() },
		hostAddress: () => Kind({ id: "home", enabled: true, n: 1 }),
	});
	const params = { id: "a|b" };
	expect(checkParams(localContract, params, context)).toEqual({ params, key: joinKey(["a|b"]) });
	expect(() => checkParams(localContract, { id: 1 }, context)).toThrow();
	expect(identityKey(localContract, "key")).toBe(joinKey([localContract.name, "key"]));
	expect(identityKey(remoteContract, "key", "principal")).toBe(joinKey([remoteContract.name, "key", "principal"]));
	const address = { id: "a|b", enabled: false, n: 2 };
	expect(checkAddress(Kind.kind, kindParams(Kind), address, context)).toEqual(Kind(address));
	expect(() => checkAddress(Kind.kind, kindParams(Kind), { id: 2 }, context)).toThrow();
});

test("argument arity checks recognize only the bare null schema", async () => {
	const { takesNoArgs } = await import("../src/contracts/contract.ts");
	const { snapshotSchema } = await import("../src/contracts/snapshot.ts");
	const snapshot = snapshotSchema({}, "args");
	const shapes: JsonValue[] = [null, false, [], {}, { type: "string" }, { type: "null", default: null }];
	for (const normal of shapes) expect(takesNoArgs({ args: { ...snapshot, normal }, result: snapshot })).toBe(false);
	expect(takesNoArgs({ args: { ...snapshot, normal: { type: "null" } }, result: snapshot })).toBe(true);
});
