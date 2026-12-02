import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { internGrants } from "../../src/contracts/grant-cache.ts";
import { currentVersion, grantedMembers } from "../../src/contracts/internal.ts";
import { grantable, hostKind, remote, str } from "../../src/contracts/index.ts";

const gc = globalThis.gc;
assert(gc, "Run this fixture with --expose-gc");
async function collected(reference: WeakRef<object>): Promise<void> {
	for (let turn = 0; turn < 100; turn++) {
		await setImmediate();
		gc!();
		await setImmediate();
		if (!reference.deref()) {
			await setImmediate();
			return;
		}
	}
	assert.fail("An unused permission value was retained");
}
async function replacedBeforeCleanup<T extends object>(create: () => T): Promise<void> {
	const old = new WeakRef(create());
	for (let turn = 0; turn < 100; turn++) {
		await setImmediate();
		gc!();
		if (old.deref()) continue;
		const replacement = create();
		await setImmediate();
		assert.equal(create(), replacement, "An older cleanup must not evict the live replacement");
		return;
	}
	assert.fail("The replaced permission value was retained");
}
const owner = {};
const kept = internGrants(owner, ["read"]);
assert.equal(internGrants(owner, ["read"]), kept);
await replacedBeforeCleanup(() => internGrants(owner, ["replace"]));
const discarded = (() => new WeakRef(internGrants(owner, ["write"])))();
await collected(discarded);
assert.deepEqual([...internGrants(owner, ["write"])], ["write"]);
const detached = (() => {
	const owner = {};
	return { owner: new WeakRef(owner), value: internGrants(owner, ["retain-value"]) };
})();
await collected(detached.owner);
assert(detached.value.has("retain-value"));
assert.equal(internGrants(owner, ["read"]), kept);

const contract = remote("cache.grant-shape", {
	version: 1,
	params: {},
	hostAddress: hostKind("cache.server"),
	state: { public: str(), private: grantable(str()) },
});
const version = currentVersion(contract);
const shape = (() => new WeakRef(grantedMembers(version, new Set(["private"]))))();
await collected(shape);
assert(grantedMembers(version, new Set(["private"])).state.has("private"));
await collected(new WeakRef(grantedMembers(version, new Set(["private"]))));
await replacedBeforeCleanup(() => grantedMembers(version, new Set(["private"])));
