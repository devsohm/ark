import type { Context } from "@ark/core/context";
import { contractData, type Contract, type ShapeOf } from "./contract.ts";
import { checkKeys, entriesOf } from "./declare.ts";
import type { Change, ChangesAfter, CurrentStep, MembersShape, OlderVersions, StepAt } from "./history.ts";
import type { Grantable, Method, Static, Ungranted } from "./schema.ts";

type Defined<T> = { readonly [K in keyof T as [T[K]] extends [never] ? never : K]: T[K] };
type Section<K extends string, T> = [keyof T] extends [never]
	? { readonly [P in K]?: Readonly<Record<string, never>> }
	: { readonly [P in K]: T };
type StateValues<S extends MembersShape["state"]> = {
	[N in keyof S as S[N] extends Grantable ? never : N]: Static<Ungranted<S[N]>>;
} & { [N in keyof S as S[N] extends Grantable ? N : never]?: Static<Ungranted<S[N]>> };
type States<Old extends MembersShape, Now extends MembersShape, C extends Change> = Defined<{
	[N in keyof Old["state"]]: N extends keyof Now["state"]
		? [N, "state"] extends C
			? (value: Static<Ungranted<Now["state"][N]>>) => Static<Ungranted<Old["state"][N]>>
			: never
		: "refuse" | ((value: StateValues<Now["state"]>) => Static<Ungranted<Old["state"][N]>>);
}>;
type Events<Old extends MembersShape, Now extends MembersShape, C extends Change> = Defined<{
	[N in keyof NonNullable<Old["events"]>]: N extends keyof NonNullable<Now["events"]>
		? [N, "event"] extends C
			?
					| "refuse"
					| ((
							value: Static<Ungranted<NonNullable<Now["events"]>[N]>>,
					  ) => Static<Ungranted<NonNullable<Old["events"]>[N]>>)
			: never
		: never;
}>;
type Keys<Old extends MembersShape, Now extends MembersShape, C extends Change> = Defined<{
	[N in keyof NonNullable<Old["keyed"]>]: N extends keyof NonNullable<Now["keyed"]>
		? [N, "keyed"] extends C
			? "refuse" | ((value: Static<NonNullable<Now["keyed"]>[N]>) => Static<NonNullable<Old["keyed"]>[N]>)
			: never
		: "refuse";
}>;
type Replaced<M extends Method> =
	| "refuse"
	| {
			readonly call: (args: Static<M["args"]>, context: Context) => Promise<Static<M["result"]>>;
			readonly args?: never;
			readonly result?: never;
	  };
type Adapt<A, R, Old extends Method, Now extends Method> = [A | R] extends [never]
	? never
	:
			| Replaced<Old>
			| ({ readonly call?: never } & ([A] extends [never]
					? { readonly args?: never }
					: { readonly args: (old: Static<Old["args"]>) => Static<Now["args"]> }) &
					([R] extends [never]
						? { readonly result?: never }
						: { readonly result: (value: Static<Now["result"]>) => Static<Old["result"]> }));
type Methods<Old extends MembersShape, Now extends MembersShape, C extends Change> = Defined<{
	[N in keyof Old["methods"]]: N extends keyof Now["methods"]
		? Adapt<
				[N, "args"] extends C ? true : never,
				[N, "result"] extends C ? true : never,
				Ungranted<Old["methods"][N]>,
				Ungranted<Now["methods"][N]>
			>
		: Replaced<Ungranted<Old["methods"][N]>>;
}>;
type Mappings<Old extends MembersShape, Now extends MembersShape, C extends Change, Local> = Section<
	"state",
	States<Old, Now, C>
> &
	Section<"methods", Methods<Old, Now, C>> &
	Section<"events", Events<Old, Now, C>> &
	Section<"keyed", Local extends "local" ? Keys<Old, Now, C> : Record<never, never>>;
export type AcceptsTable<C extends Contract> = {
	readonly [V in OlderVersions<ShapeOf<C>["history"]>]?: Mappings<
		StepAt<ShapeOf<C>["history"], V>["members"],
		CurrentStep<ShapeOf<C>["history"]>["members"],
		ChangesAfter<ShapeOf<C>["history"], V>,
		ShapeOf<C>["kind"]
	>;
};
export type AcceptedVersion = { readonly version: number; readonly fingerprint: string };
type StateNeed = "removed" | "changed";
type KeyedNeed = StateNeed | "rekeyed";
type MethodNeed = { removed: boolean; args: boolean; result: boolean };
function section<N>(
	raw: unknown,
	required: ReadonlyMap<string, N>,
	path: string,
	check: (value: unknown, need: N, path: string) => void,
): void {
	const supplied = new Map(raw === undefined ? [] : entriesOf(raw, path));
	for (const name of supplied.keys()) if (!required.has(name)) throw new Error(`${path}.${name}: unnecessary mapping`);
	for (const [name, need] of required) {
		if (!supplied.has(name)) throw new Error(`${path}.${name}: missing mapping`);
		check(supplied.get(name), need, `${path}.${name}`);
	}
}
function stateMapping(raw: unknown, need: StateNeed, path: string): void {
	if (typeof raw !== "function" && !(need === "removed" && raw === "refuse"))
		throw new Error(`${path}: expected ${need === "removed" ? 'a function or "refuse"' : "a function"}`);
}
function keyedMapping(raw: unknown, need: KeyedNeed, path: string): void {
	if (raw !== "refuse" && !(need === "changed" && typeof raw === "function"))
		throw new Error(
			`${path}: expected ${need === "changed" ? 'a function or "refuse"' : '"refuse"'}${need === "rekeyed" ? " (its key kind changed: a value mapping cannot map keys)" : ""}`,
		);
}
function methodMapping(raw: unknown, need: MethodNeed, path: string): void {
	if (raw === "refuse") return;
	checkKeys(raw, ["args", "result", "call"], path);
	const fields = raw as Record<string, unknown>;
	if (need.removed || fields.call !== undefined) {
		if (typeof fields.call !== "function" || fields.args !== undefined || fields.result !== undefined)
			throw new Error(`${path}: expected { call } or "refuse"`);
		return;
	}
	for (const key of ["args", "result"] as const) {
		const value = fields[key];
		if (!need[key] && value !== undefined) throw new Error(`${path}.${key}: unnecessary mapping`);
		if (need[key] && value === undefined) throw new Error(`${path}.${key}: missing mapping`);
		if (need[key] && typeof value !== "function") throw new Error(`${path}.${key}: expected a function`);
	}
}
export function checkAccepts<C extends Contract>(
	contract: C,
	accepts: AcceptsTable<C>,
): { readonly versions: readonly AcceptedVersion[] } {
	const data = contractData(contract),
		current = data.versions.at(-1)!.members;
	const versions = entriesOf(accepts, `${data.name} accepts`).map(([key, raw]) => {
		const path = `${data.name} accepts[${key}]`,
			index = data.versions.findIndex((item) => String(item.version) === key);
		if (index < 0 || index === data.versions.length - 1) throw new Error(`${path}: not an older version`);
		const old = data.versions[index]!,
			before = old.members;
		// An explicit edit needs an adapter even when its schema bytes are unchanged.
		const edits = new Set(
			data.versions.slice(index + 1).flatMap((item) => item.changes.map((change) => JSON.stringify(change))),
		);
		const changed = (member: string, side: Change[1]) => edits.has(JSON.stringify([member, side]));
		const states = new Map<string, StateNeed>(),
			methods = new Map<string, MethodNeed>(),
			events = new Map<string, true>(),
			keyed = new Map<string, KeyedNeed>();
		for (const member of before.events.keys())
			if (current.events.has(member) && changed(member, "event")) events.set(member, true);
		for (const [member, schema] of before.keyed) {
			if (!current.keyed.has(member)) keyed.set(member, "removed");
			else if (current.keyed.get(member)!.key?.kind !== schema.key?.kind) keyed.set(member, "rekeyed");
			else if (changed(member, "keyed")) keyed.set(member, "changed");
		}
		for (const member of before.state.keys()) {
			if (!current.state.has(member)) states.set(member, "removed");
			else if (changed(member, "state")) states.set(member, "changed");
		}
		for (const member of before.methods.keys()) {
			const need = {
				removed: !current.methods.has(member),
				args: changed(member, "args"),
				result: changed(member, "result"),
			};
			if (need.removed || need.args || need.result) methods.set(member, need);
		}
		checkKeys(raw, ["state", "methods", "keyed", "events"], path);
		const mappings = raw as Record<string, unknown>;
		section(mappings.state, states, `${path}.state`, stateMapping);
		section(mappings.methods, methods, `${path}.methods`, methodMapping);
		section(mappings.keyed, keyed, `${path}.keyed`, keyedMapping);
		section(mappings.events, events, `${path}.events`, (mapping, _need, label) => {
			if (mapping !== "refuse" && typeof mapping !== "function")
				throw new Error(`${label}: expected a function or "refuse"`);
		});
		return { version: old.version, fingerprint: old.fingerprint };
	});
	return { versions };
}
