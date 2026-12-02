import type { JsonValue } from "@ark/core/json";
import { type Kind, type MembersData, type VersionData } from "./contract.ts";
import type { Change } from "./history.ts";
import type { ParamsData } from "./params.ts";
import type { TSchema } from "./schema.ts";
import { snapshotSchema } from "./snapshot.ts";

export const NORMAL_FORM_VERSION = 2;
export function hash64(text: string): string {
	let first = 2166136261,
		second = 3421674724;
	for (const byte of new TextEncoder().encode(text)) {
		first = Math.imul(first ^ byte, 16777619);
		second = Math.imul(second ^ byte, 16777623);
	}
	return [second, first].map((value) => (value >>> 0).toString(16).padStart(8, "0")).join("");
}
export function fingerprintOf(normal: JsonValue): string {
	return hash64(JSON.stringify({ normalFormVersion: NORMAL_FORM_VERSION, value: normal }));
}
function members(variant: MembersData): JsonValue {
	const entries: [string, JsonValue][] = [];
	for (const [name, query] of variant.queries)
		entries.push([
			name,
			{
				queries: query.item.normal,
				args: Object.fromEntries([...query.args.keys()].sort().map((key) => [key, query.args.get(key)!.normal])),
			},
		]);
	for (const [name, state] of variant.state) entries.push([name, { state: state.normal }]);
	for (const [name, schema] of variant.events) entries.push([name, { event: schema.normal }]);
	for (const [name, keyed] of variant.keyed)
		entries.push([
			name,
			keyed.key === undefined ? { keyed: keyed.normal } : { keyed: keyed.normal, key: keyed.key.kind },
		]);
	for (const [name, method] of variant.methods)
		entries.push([name, { args: method.args.normal, result: method.result.normal }]);
	return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
export function materialize(
	kind: Kind,
	params: ParamsData,
	version: number,
	shape: MembersData,
	grantable: ReadonlySet<string>,
	flags: readonly string[],
	changes: readonly Change[],
): VersionData {
	const normal: JsonValue =
		kind === "local"
			? { kind, params: params.normal, members: members(shape) }
			: {
					kind,
					params: params.normal,
					members: members(shape),
					grantable: [...grantable].sort(),
					flags: [...flags].sort(),
				};
	return {
		version,
		fingerprint: fingerprintOf(normal),
		members: shape,
		grantable,
		grants: [...grantable, ...flags].sort(),
		changes,
	};
}

export function schemaFingerprint(schema: TSchema, name: string): string {
	return fingerprintOf(snapshotSchema(schema, name).normal);
}
