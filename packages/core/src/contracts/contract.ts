import type { TNull } from "typebox";
import type { Context } from "@ark/core/context";
import type { Watchable, WatchHandle } from "@ark/core/watch";
import type { Change, CurrentStep, History, MembersShape } from "./history.ts";
import type { Address, KindShape } from "./host-kind.ts";
import type { Params, ParamsData } from "./params.ts";
import type { Grantable, Method, QueriesMember, Static, TSchema, Ungranted } from "./schema.ts";
import type { MessageData } from "./message.ts";
import type { Snapshot } from "./snapshot.ts";

export type Kind = "remote" | "local";
export type ContractShape = {
	readonly kind: Kind;
	readonly name: string;
	readonly params: Params;
	readonly history: History;
	readonly admission?: TSchema;
	readonly flags?: Readonly<Record<string, MessageData>>;
};
export interface Contract<S extends ContractShape = ContractShape> {
	readonly kind: S["kind"];
	readonly name: S["name"];
	readonly version: number;
	readonly fingerprint: string;
	readonly "~shape"?: S;
}
export type ShapeOf<C extends Contract> = NonNullable<C["~shape"]>;
export type CurrentMembers<C extends Contract> = CurrentStep<ShapeOf<C>["history"]>["members"];
export type GrantableIn<S extends MembersShape> = {
	[K in "state" | "methods" | "events"]: {
		[N in keyof S[K]]: S[K][N] extends Grantable ? N : never;
	}[keyof S[K]];
}["state" | "methods" | "events"];
export type GrantableName<C extends Contract> = (
	| GrantableIn<CurrentMembers<C>>
	| (ShapeOf<C> extends { readonly flags: infer F } ? keyof F : never)
) &
	string;
type AdmittedData<C extends Contract, G> =
	ShapeOf<C> extends { readonly admission: infer S extends TSchema }
		? Static<S> & G
		: [GrantableName<C>] extends [never]
			? never
			: G;
export type AdmittedOf<C extends Contract> = AdmittedData<C, { readonly granted: ReadonlySet<GrantableName<C>> }>;
export type AllowedOf<C extends Contract> = AdmittedData<C, { readonly granted?: readonly GrantableName<C>[] }>;
export type ParamsOf<C extends Contract> = { [F in keyof ShapeOf<C>["params"]]: Static<ShapeOf<C>["params"][F]> };
type Call<M extends Method, X extends Context> = M["args"] extends TNull
	? (context: X) => Promise<Static<M["result"]>>
	: (args: Static<M["args"]>, context: X) => Promise<Static<M["result"]>>;
export interface KeyedWatchable<T, Key = string> {
	get(key: Key, context: Context): Promise<T | undefined>;
	watch(key: Key, context: Context): Promise<WatchHandle<T> | undefined>;
	at(key: Key): Watchable<T>;
}
export interface EventSubscription {
	stop(): void;
}
export interface EventMember<T> {
	on(listener: (event: { readonly value: T; readonly at: number }) => void, ctx: Context): Promise<EventSubscription>;
}
export interface EventSource<T> extends EventMember<T> {
	emit(value: T): void;
}
export type QueryPage<T> = { readonly items: T[]; readonly next?: string };
export interface NamedQuery<T, A> {
	page(args: A, limit: number, context: Context, options?: { readonly after?: string }): Promise<QueryPage<T>>;
	readonly "~args"?: A;
}
export type NamedQueriesOf<Q> =
	Q extends QueriesMember<infer I, infer A> ? { readonly [N in keyof A]: NamedQuery<Static<I>, Static<A[N]>> } : never;
export type HostKeyed<S, K extends KindShape> = S & { readonly "~key"?: K };
export type KeyOfMember<S> = S extends { readonly "~key"?: infer K }
	? K extends KindShape
		? Address<K>
		: string
	: string;
export type MembersImplementation<V extends MembersShape, X extends Context = Context> = {
	[M in
		| keyof V["state"]
		| keyof V["methods"]
		| keyof NonNullable<V["keyed"]>
		| keyof NonNullable<V["events"]>
		| keyof NonNullable<V["queries"]>]: M extends keyof V["methods"]
		? Call<Ungranted<V["methods"][M]>, X>
		: M extends keyof V["state"]
			? Watchable<Static<Ungranted<V["state"][M]>>>
			: M extends keyof NonNullable<V["keyed"]>
				? KeyedWatchable<Static<NonNullable<V["keyed"]>[M]>, KeyOfMember<NonNullable<V["keyed"]>[M]>>
				: M extends keyof NonNullable<V["events"]>
					? EventMember<Static<Ungranted<NonNullable<V["events"]>[M]>>>
					: M extends keyof NonNullable<V["queries"]>
						? NamedQueriesOf<NonNullable<V["queries"]>[M]>
						: never;
};
export type Implementation<C extends Contract, X extends Context = Context> = {
	[M in keyof MembersImplementation<CurrentMembers<C>, X>]: ShapeOf<C>["kind"] extends "remote"
		? M extends Exclude<GrantableIn<CurrentMembers<C>>, keyof CurrentMembers<C>["methods"]>
			? () => MembersImplementation<CurrentMembers<C>, X>[M]
			: MembersImplementation<CurrentMembers<C>, X>[M]
		: MembersImplementation<CurrentMembers<C>, X>[M];
};
export type MemberKind = "state" | "method" | "keyed" | "event" | "queries";
export type HostAddress = (params: ParamsOf<Contract>) => Address;
export type MethodData = { readonly args: Snapshot; readonly result: Snapshot };
export type KeyedSnapshot = Snapshot & { readonly key?: KindShape };
export type QueriesData = { readonly item: Snapshot; readonly args: ReadonlyMap<string, Snapshot> };
export type MembersData = {
	readonly state: ReadonlyMap<string, Snapshot>;
	readonly methods: ReadonlyMap<string, MethodData>;
	readonly keyed: ReadonlyMap<string, KeyedSnapshot>;
	readonly events: ReadonlyMap<string, Snapshot>;
	readonly queries: ReadonlyMap<string, QueriesData>;
};
export type VersionData = {
	readonly version: number;
	readonly fingerprint: string;
	readonly members: MembersData;
	readonly grantable: ReadonlySet<string>;
	readonly grants: readonly string[];
	readonly changes: readonly Change[];
};
export type ContractData = {
	readonly kind: Kind;
	readonly name: string;
	readonly params: ParamsData;
	readonly hostAddress: HostAddress | undefined;
	readonly versions: readonly VersionData[];
	readonly kinds: ReadonlyMap<string, MemberKind>;
	readonly admission: AdmissionData | undefined;
	readonly flags: ReadonlyMap<string, MessageData>;
};
export type AdmissionData = { readonly schema: Snapshot; readonly fingerprint: string };
const declarations = new WeakMap<Contract, ContractData>();
export function createContract<C extends Contract>(data: ContractData): C {
	const latest = data.versions.at(-1)!;
	const contract: Contract = {
		kind: data.kind,
		name: data.name,
		version: latest.version,
		fingerprint: latest.fingerprint,
	};
	declarations.set(contract, data);
	return contract as C;
}
export function contractData(contract: Contract): ContractData {
	const found = declarations.get(contract);
	if (!found) throw new Error(`${contract.name}: not a declared contract (spread and hand-built copies are refused)`);
	return found;
}
export function takesNoArgs(method: MethodData): boolean {
	const node = method.args.normal;
	return (
		node !== null &&
		typeof node === "object" &&
		!Array.isArray(node) &&
		node.type === "null" &&
		Object.keys(node).length === 1
	);
}
export function currentVersion(contract: Contract): VersionData {
	return contractData(contract).versions.at(-1)!;
}
export function currentMembers(contract: Contract): MembersData {
	return currentVersion(contract).members;
}
export function memberNames(contract: Contract): MemberNames {
	const members = currentMembers(contract);
	return {
		state: Array.from(members.state.keys()),
		methods: Array.from(members.methods.keys()),
		events: Array.from(members.events.keys()),
	};
}
export function versionAt(contract: Contract, version: number): VersionData {
	return contractData(contract).versions.find((item) => item.version === version)!;
}
export type MemberNames = {
	readonly state: readonly string[];
	readonly methods: readonly string[];
	readonly events: readonly string[];
};
const noEvents: readonly string[] = [];
const orders = new WeakMap<MembersData, MemberNames>();
export function memberOrder(members: MembersData): MemberNames {
	let result = orders.get(members);
	if (result) return result;
	result = {
		state: [...members.state.keys()].sort(),
		methods: [...members.methods.keys()].sort(),
		events: members.events.size ? [...members.events.keys()].sort() : noEvents,
	};
	orders.set(members, result);
	return result;
}
export const NO_GRANTS: ReadonlySet<string> = new Set();
type ShapeCache = {
	readonly sets: WeakMap<ReadonlySet<string>, MembersData>;
	readonly names: Map<string, WeakRef<MembersData>>;
	readonly cleanup: FinalizationRegistry<{ key: string; ref: WeakRef<MembersData> }>;
};
const shapes = new WeakMap<VersionData, ShapeCache>();
function shapeCache(): ShapeCache {
	const names = new Map<string, WeakRef<MembersData>>();
	return {
		names,
		sets: new WeakMap(),
		cleanup: new FinalizationRegistry(({ key, ref }) => {
			if (names.get(key) === ref) names.delete(key);
		}),
	};
}
export function grantedMembers(version: VersionData, granted: ReadonlySet<string>): MembersData {
	if (!version.grantable.size) return version.members;
	let cached = shapes.get(version);
	if (!cached) shapes.set(version, (cached = shapeCache()));
	let result = cached.sets.get(granted);
	if (result) return result;
	const key = JSON.stringify([...version.grantable].filter((name) => granted.has(name)).sort());
	result = cached.names.get(key)?.deref();
	if (!result) {
		const keep = <T>(source: ReadonlyMap<string, T>): ReadonlyMap<string, T> =>
			new Map([...source].filter(([name]) => !version.grantable.has(name) || granted.has(name)));
		result = {
			state: keep(version.members.state),
			methods: keep(version.members.methods),
			events: keep(version.members.events),
			keyed: version.members.keyed,
			queries: version.members.queries,
		};
		const ref = new WeakRef(result);
		cached.names.set(key, ref);
		cached.cleanup.register(result, { key, ref });
	}
	cached.sets.set(granted, result);
	return result;
}
const noIndexes: number[] = [];
export function grantIndexes(version: VersionData, granted: ReadonlySet<string>): number[] {
	if (granted.size === 0) return noIndexes;
	return version.grants.flatMap((name, index) => (granted.has(name) ? [index] : []));
}
