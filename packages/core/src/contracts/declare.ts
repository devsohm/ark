import {
	createContract,
	NO_GRANTS,
	type Contract,
	type HostAddress,
	type HostKeyed,
	type KeyedSnapshot,
	type Kind,
	type MemberKind,
	type MembersData,
	type MethodData,
	type QueriesData,
	type AdmissionData,
} from "./contract.ts";
import { fingerprintOf, materialize } from "./fingerprint.ts";
import { type Address, type KindShape, kindParams } from "./host-kind.ts";
import { isMessageData, type MessageData } from "./message.ts";
import { checkName } from "./names.ts";
import { readParams, type Params, type RequiredFields } from "./params.ts";
import {
	EventDeclaration,
	Grantable,
	KeyedMember,
	Method,
	QueriesMember,
	type Static,
	type TSchema,
} from "./schema.ts";
import { snapshotArguments, snapshotSchema, type Snapshot } from "./snapshot.ts";

type State = Readonly<Record<string, TSchema | Grantable<TSchema>>>;
type Methods = Readonly<Record<string, Method | Grantable<Method>>>;
type Unique<A, B> = { [N in keyof A]: N extends keyof B ? never : A[N] };
type Marker = Method | KeyedMember | EventDeclaration | QueriesMember;
type LocalMember = TSchema | Marker;
type Local<M extends Readonly<Record<string, LocalMember>>> = {
	state: { [N in keyof M as M[N] extends Marker ? never : N]: Exclude<M[N], Marker> };
	methods: { [N in keyof M as M[N] extends Method ? N : never]: Extract<M[N], Method> };
	queries: { [N in keyof M as M[N] extends QueriesMember ? N : never]: Extract<M[N], QueriesMember> };
	events: {
		[N in keyof M as M[N] extends EventDeclaration ? N : never]: M[N] extends EventDeclaration<infer S> ? S : never;
	};
	keyed: {
		[N in keyof M as M[N] extends KeyedMember ? N : never]: M[N] extends KeyedMember<infer S, infer K>
			? K extends KindShape
				? HostKeyed<S, K>
				: S
			: never;
	};
};

export function remote<
	const N extends string,
	const P extends Params,
	const V extends number,
	const S extends State = Record<never, never>,
	const M extends Methods = Record<never, never>,
	const E extends State = Record<never, never>,
	const F extends Readonly<Record<string, MessageData>> = Record<never, never>,
	A extends TSchema = never,
>(
	name: N,
	declaration: {
		readonly version: V;
		readonly params: P & NoInfer<RequiredFields<P>>;
		readonly hostAddress: (params: { [K in keyof P]: Static<P[K]> }) => Address;
		readonly admission?: A;
		readonly state?: S & NoInfer<Unique<S, M & E & F>>;
		readonly methods?: M & NoInfer<Unique<M, S & E & F>>;
		readonly events?: E & NoInfer<Unique<E, S & M & F>>;
		readonly flags?: F & NoInfer<Unique<F, S & M & E>>;
	},
): Contract<
	{
		kind: "remote";
		name: N;
		params: P;
		history: [{ version: `${V}`; members: { state: S; methods: M; events: E }; changes: never }];
	} & ([A] extends [never] ? unknown : { admission: A }) &
		([keyof F] extends [never] ? unknown : { flags: F })
> {
	checkName(name, "A contract name");
	checkKeys(
		declaration,
		["version", "params", "hostAddress", "admission", "state", "methods", "events", "flags"],
		name,
	);
	const hostAddress = declaration.hostAddress;
	if (typeof hostAddress !== "function") throw new Error(`${name}.hostAddress: expected a function of the params`);
	const grantable = new Set<string>();
	const unwrap = (member: string, value: unknown): unknown => {
		if (!(value instanceof Grantable)) return value;
		grantable.add(member);
		return value.member;
	};
	const state = new Map(
		entriesOf(declaration.state ?? {}, `${name}.state`).map(([member, value]) => {
			const schema = unwrap(member, value),
				path = `${name}.state.${member}`;
			if (schema instanceof Method) throw new Error(`${path}: a method belongs in methods`);
			if (schema instanceof KeyedMember) throw new Error(`${path}: keyed members are only in local contracts`);
			if (schema instanceof EventDeclaration) throw new Error(`${path}: an event belongs in events`);
			if (schema instanceof QueriesMember) throw new Error(`${path}: queries members are only in local contracts`);
			return [member, snapshotSchema(schema, path)] as const;
		}),
	);
	const methods = new Map(
		entriesOf(declaration.methods ?? {}, `${name}.methods`).map(([member, value]) => {
			const method = unwrap(member, value);
			if (!(method instanceof Method)) throw new Error(`${name}.methods.${member}: expected method(...)`);
			return [member, readMethod(method, `${name}.methods.${member}`)] as const;
		}),
	);
	const events = new Map(
		entriesOf(declaration.events ?? {}, `${name}.events`).map(([member, value]) => {
			const schema = unwrap(member, value),
				path = `${name}.events.${member}`;
			if (schema instanceof Method || schema instanceof KeyedMember || schema instanceof EventDeclaration)
				throw new Error(`${path}: expected the schema of the event's values`);
			return [member, eventSnapshot(schema, path)] as const;
		}),
	);
	const flags = new Map(
		entriesOf(declaration.flags ?? {}, `${name}.flags`).map(([flag, label]) => {
			if (!isMessageData(label))
				throw new Error(`${name}.flags.${flag}: expected its label as a message ({ namespace, key, params })`);
			return [flag, label] as const;
		}),
	);
	return declare(
		"remote",
		name,
		declaration,
		{ state, methods, events, keyed: new Map(), queries: new Map() },
		grantable,
		flags,
		hostAddress as HostAddress,
		declaration.admission === undefined ? undefined : admissionSnapshot(declaration.admission, `${name}.admission`),
	);
}

export function admissionSnapshot(schema: unknown, path: string): AdmissionData {
	const owned = snapshotSchema(schema, path);
	if (owned.bytes) throw new Error(`${path}: an admission's value is JSON only (no bytes())`);
	const normal = owned.normal;
	if (!normal || typeof normal !== "object" || Array.isArray(normal) || normal.type !== "object")
		throw new Error(`${path}: an admission's data is an obj(...)`);
	if (normal.properties && typeof normal.properties === "object" && Object.hasOwn(normal.properties, "granted"))
		throw new Error(`${path}: "granted" is Ark's: the admitted data has no field of that name`);
	return { schema: owned, fingerprint: fingerprintOf(normal) };
}

export function local<
	const N extends string,
	const P extends Params,
	const V extends number,
	const M extends Readonly<Record<string, LocalMember>>,
>(
	name: N,
	declaration: { readonly version: V; readonly params: P & NoInfer<RequiredFields<P>>; readonly members: M },
): Contract<{ kind: "local"; name: N; params: P; history: [{ version: `${V}`; members: Local<M>; changes: never }] }> {
	checkName(name, "A contract name");
	checkKeys(declaration, ["version", "params", "members"], name);
	const state = new Map<string, Snapshot>(),
		methods = new Map<string, MethodData>(),
		events = new Map<string, Snapshot>(),
		keyed = new Map<string, KeyedSnapshot>(),
		queries = new Map<string, QueriesData>();
	for (const [member, value] of entriesOf(declaration.members, `${name}.members`)) {
		const path = `${name}.members.${member}`;
		if (value instanceof Grantable) throw new Error(`${path}: only a remote contract has grantable members`);
		if (value instanceof Method) methods.set(member, readMethod(value, path));
		else if (value instanceof QueriesMember) {
			const args = new Map(
				entriesOf(value.args, `${path}.args`).map(([query, schema]) => [
					query,
					queryArguments(schema, `${path}.args.${query}`),
				]),
			);
			queries.set(member, { args, item: snapshotSchema(value.item, `${path}.item`) });
		} else if (value instanceof KeyedMember) keyed.set(member, keyedSnapshot(value.schema, value.key, path));
		else if (value instanceof EventDeclaration) events.set(member, eventSnapshot(value.schema, path));
		else state.set(member, snapshotSchema(value, path));
	}
	return declare("local", name, declaration, { state, methods, events, keyed, queries }, NO_GRANTS, new Map());
}

function declare<C extends Contract>(
	kind: Kind,
	name: string,
	declaration: { readonly version: number; readonly params: unknown },
	members: MembersData,
	grantable: ReadonlySet<string>,
	flags: ReadonlyMap<string, MessageData>,
	hostAddress?: HostAddress,
	admission?: AdmissionData,
): C {
	const version = declaration.version;
	if (!Number.isSafeInteger(version) || version < 1) throw new Error(`${name}.version: expected a positive integer`);
	const kinds = new Map<string, MemberKind>();
	checkMembers(members, kinds, (member, type) => memberPath(name, kind, member, type));
	for (const flag of flags.keys()) {
		if (reserved.has(flag)) throw new Error(`${name}.flags.${flag}: "${flag}" is reserved: a reference has it`);
		if (kinds.has(flag)) throw new Error(`${name}.flags.${flag}: "${flag}" is a member: a name is a member or a flag`);
	}
	const params = readParams(entriesOf(declaration.params, `${name}.params`), `${name}.params`);
	return createContract({
		kind,
		name,
		params,
		hostAddress,
		admission,
		flags,
		kinds,
		versions: [materialize(kind, params, version, members, grantable, [...flags.keys()], [])],
	});
}

export function keyedSnapshot(schema: unknown, key: KindShape | undefined, path: string): KeyedSnapshot {
	const snapshot = snapshotSchema(schema, path);
	if (key === undefined) return snapshot;
	kindParams(key);
	return { ...snapshot, key };
}
export function eventSnapshot(schema: unknown, path: string): Snapshot {
	const value = snapshotSchema(schema, path);
	if (value.bytes) throw new Error(`${path}: an event's values are JSON only (no bytes())`);
	return value;
}
export function queryArguments(schema: unknown, path: string): Snapshot {
	const value = snapshotArguments(schema, path);
	if (value.bytes) throw new Error(`${path}: a query's arguments are JSON only (no bytes())`);
	return value;
}
export function readMethod(method: Method, path: string): MethodData {
	return {
		args: snapshotArguments(method.args, `${path}.args`),
		result: snapshotSchema(method.result, `${path}.result`),
	};
}
const reserved = new Set(["then", "release", "granted", "state", "retry"]);
export function checkMembers(
	members: MembersData,
	kinds: Map<string, MemberKind>,
	path: (member: string, kind: MemberKind) => string,
): void {
	const seen = new Set<string>();
	for (const type of ["queries", "state", "keyed", "event", "method"] as const)
		for (const member of (type === "method"
			? members.methods
			: type === "event"
				? members.events
				: members[type]
		).keys()) {
			const label = path(member, type);
			if (seen.has(member)) throw new Error(`${label}: "${member}" is declared twice`);
			seen.add(member);
			if (reserved.has(member)) throw new Error(`${label}: "${member}" is reserved: a reference has it`);
			const previous = kinds.get(member);
			if (previous !== undefined && previous !== type)
				throw new Error(
					`${label}: "${member}" is ${previous === "event" ? "an" : "a"} ${previous} member; its kind never changes`,
				);
			kinds.set(member, type);
		}
}
export function memberPath(base: string, kind: Kind, member: string, type: MemberKind): string {
	return `${base}.${kind === "local" ? "members" : type === "method" ? "methods" : type === "event" ? "events" : "state"}.${member}`;
}
export function checkKeys(source: unknown, allowed: readonly string[], path: string): void {
	for (const [key] of entriesOf(source, path))
		if (!allowed.includes(key)) throw new Error(`${path}: unknown key "${key}"`);
}
export function entriesOf(source: unknown, path: string): [string, unknown][] {
	if (!source || typeof source !== "object" || Array.isArray(source)) throw new Error(`${path}: expected an object`);
	return Object.entries(source);
}
