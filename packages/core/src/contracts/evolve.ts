import {
	contractData,
	createContract,
	type Contract,
	type ContractShape,
	type CurrentMembers,
	type HostKeyed,
	type Kind,
	type ShapeOf,
} from "./contract.ts";
import { admissionSnapshot, checkMembers, eventSnapshot, keyedSnapshot, memberPath, readMethod } from "./declare.ts";
import type { HostKind, KindShape } from "./host-kind.ts";
import type { Params } from "./params.ts";
import { materialize } from "./fingerprint.ts";
import type { Change, CurrentStep, Increment, MembersShape } from "./history.ts";
import { Grantable, Method, type TSchema, type Ungranted } from "./schema.ts";
import { snapshotArguments, snapshotSchema } from "./snapshot.ts";

type Put<V extends MembersShape, K extends keyof MembersShape, N extends string, T> = {
	[S in keyof V | K]: S extends K
		? {
				[M in keyof NonNullable<V[K]> | N]: M extends N ? T : NonNullable<V[K]>[M & keyof NonNullable<V[K]>];
			}
		: V[S & keyof V];
};
type Drop<V extends MembersShape, K extends keyof MembersShape, N extends string> = {
	[S in keyof V]: S extends K ? Omit<NonNullable<V[S]>, N> : V[S];
};
type Mark<Previous, T extends TSchema | Method> = Previous extends Grantable ? Grantable<T> : T;
type Added<K extends Kind, T extends TSchema | Method> = K extends "remote" ? T | Grantable<T> : T;
type Edits<V extends MembersShape, C extends Change> = { readonly "~members"?: V; readonly "~changes"?: C };
interface Methods<K extends Kind, V extends MembersShape, C extends Change> extends Edits<V, C> {
	state<N extends keyof V["state"] & string, S extends TSchema>(
		member: N,
		schema: S,
	): Editor<K, Put<V, "state", N, Mark<V["state"][N], S>>, C | [N, "state"]>;
	addState<const N extends string, S extends Added<K, TSchema>>(
		member: N,
		schema: S,
	): Editor<K, Put<V, "state", N, S>, C | [N, "state"]>;
	removeState<N extends keyof V["state"] & string>(member: N): Editor<K, Drop<V, "state", N>, C>;
	args<N extends keyof V["methods"] & string, A extends TSchema>(
		member: N,
		args: A,
	): Editor<
		K,
		Put<V, "methods", N, Mark<V["methods"][N], Method<A, Ungranted<V["methods"][N]>["result"]>>>,
		C | [N, "args"]
	>;
	result<N extends keyof V["methods"] & string, R extends TSchema>(
		member: N,
		result: R,
	): Editor<
		K,
		Put<V, "methods", N, Mark<V["methods"][N], Method<Ungranted<V["methods"][N]>["args"], R>>>,
		C | [N, "result"]
	>;
	method<N extends keyof V["methods"] & string, A extends TSchema, R extends TSchema>(
		member: N,
		args: A,
		result: R,
	): Editor<K, Put<V, "methods", N, Mark<V["methods"][N], Method<A, R>>>, C | [N, "args" | "result"]>;
	addMethod<const N extends string, A extends TSchema, R extends TSchema>(
		member: N,
		args: A,
		result: R,
	): Editor<K, Put<V, "methods", N, Method<A, R>>, C | [N, "args" | "result"]>;
	addMethod<const N extends string, M extends Grantable<Method>>(
		member: N & (K extends "remote" ? string : never),
		declared: M,
	): Editor<K, Put<V, "methods", N, M>, C | [N, "args" | "result"]>;
	removeMethod<N extends keyof V["methods"] & string>(member: N): Editor<K, Drop<V, "methods", N>, C>;
	event<N extends keyof NonNullable<V["events"]> & string, S extends TSchema>(
		member: N,
		schema: S,
	): Editor<K, Put<V, "events", N, Mark<NonNullable<V["events"]>[N], S>>, C | [N, "event"]>;
	addEvent<const N extends string, S extends Added<K, TSchema>>(
		member: N,
		schema: S,
	): Editor<K, Put<V, "events", N, S>, C | [N, "event"]>;
	removeEvent<N extends keyof NonNullable<V["events"]> & string>(member: N): Editor<K, Drop<V, "events", N>, C>;
}
interface RemoteEditor<V extends MembersShape, C extends Change> extends Methods<"remote", V, C> {
	admission<S extends TSchema>(schema: S): Edits<V, C> & { readonly "~admission"?: S };
}
interface LocalEditor<V extends MembersShape, C extends Change> extends Methods<"local", V, C> {
	keyed<N extends keyof NonNullable<V["keyed"]> & string, S extends TSchema>(
		member: N,
		schema: S,
	): LocalEditor<Put<V, "keyed", N, S>, C | [N, "keyed"]>;
	keyed<N extends keyof NonNullable<V["keyed"]> & string, S extends TSchema, H extends string, P extends Params>(
		member: N,
		schema: S,
		key: HostKind<H, P>,
	): LocalEditor<Put<V, "keyed", N, HostKeyed<S, HostKind<H, P>>>, C | [N, "keyed"]>;
	addKeyed<const N extends string, S extends TSchema>(
		member: N,
		schema: S,
	): LocalEditor<Put<V, "keyed", N, S>, C | [N, "keyed"]>;
	addKeyed<const N extends string, S extends TSchema, H extends string, P extends Params>(
		member: N,
		schema: S,
		key: HostKind<H, P>,
	): LocalEditor<Put<V, "keyed", N, HostKeyed<S, HostKind<H, P>>>, C | [N, "keyed"]>;
	removeKeyed<N extends keyof NonNullable<V["keyed"]> & string>(member: N): LocalEditor<Drop<V, "keyed", N>, C>;
}
type Editor<K extends Kind, V extends MembersShape, C extends Change> = K extends "local"
	? LocalEditor<V, C>
	: RemoteEditor<V, C>;
type Next<S extends ContractShape, E extends Edits<MembersShape, Change>> = {
	kind: S["kind"];
	name: S["name"];
	params: S["params"];
	history: [
		...S["history"],
		{
			version: Increment<CurrentStep<S["history"]>["version"]>;
			members: NonNullable<E["~members"]>;
			changes: NonNullable<E["~changes"]>;
		},
	];
} & ("~admission" extends keyof E
	? { admission: NonNullable<E["~admission"]> }
	: S extends { readonly admission: infer A extends TSchema }
		? { admission: A }
		: unknown) &
	(S extends { readonly flags: infer F } ? { flags: F } : unknown);
export function editWith<E>(editor: E, edit: (editor: E) => unknown, what: string): void {
	if (edit(editor) !== editor) throw new Error(`${what} must return the editor it was given`);
}
export function evolve<C extends Contract, E extends Edits<MembersShape, Change>>(
	previous: C,
	edit: (editor: Editor<ShapeOf<C>["kind"], CurrentMembers<C>, never>) => E,
): Contract<Next<ShapeOf<C>, E>> {
	const data = contractData(previous),
		latest = data.versions.at(-1)!,
		version = latest.version + 1;
	const path = `${data.name} v${version}`;
	const members = {
		state: new Map(latest.members.state),
		methods: new Map(latest.members.methods),
		events: new Map(latest.members.events),
		keyed: new Map(latest.members.keyed),
		queries: latest.members.queries,
	};
	const kinds = new Map(data.kinds),
		grantable = new Set(latest.grantable),
		changes: Change[] = [];
	let admission = data.admission;
	const at = (member: string, kind: "state" | "method" | "event" | "keyed") =>
		memberPath(path, data.kind, member, kind);
	const checked = () => {
		checkMembers(members, kinds, (member, kind) => memberPath(path, data.kind, member, kind));
		return editor;
	};
	const newMember = (member: string, kind: "state" | "method" | "event" | "keyed") => {
		if (Object.values(members).some((section) => section.has(member)))
			throw new Error(`${at(member, kind)}: already declared`);
		if (data.flags.has(member)) throw new Error(`${at(member, kind)}: already declared`);
	};
	const unmark = (member: string, kind: "state" | "method" | "event", value: unknown): unknown => {
		const marked = value instanceof Grantable;
		if (data.kinds.get(member) === kind && marked !== data.versions.some((item) => item.grantable.has(member)))
			throw new Error(`${at(member, kind)}: whether it is grantable never changes across a history`);
		if (!marked) return value;
		if (data.kind === "local") throw new Error(`${at(member, kind)}: only a remote contract has grantable members`);
		grantable.add(member);
		return value.member;
	};
	const state = (add: boolean, member: string, schema: unknown) => {
		if (add) {
			newMember(member, "state");
			schema = unmark(member, "state", schema);
		} else if (!members.state.has(member)) throw new Error(`${at(member, "state")}: no such state member`);
		members.state.set(member, snapshotSchema(schema, at(member, "state")));
		changes.push([member, "state"]);
		return checked();
	};
	const event = (add: boolean, member: string, schema: unknown) => {
		if (add) {
			newMember(member, "event");
			schema = unmark(member, "event", schema);
		} else if (!members.events.has(member)) throw new Error(`${at(member, "event")}: no such event member`);
		members.events.set(member, eventSnapshot(schema, at(member, "event")));
		changes.push([member, "event"]);
		return checked();
	};
	const method = (member: string, args: TSchema | undefined, result: TSchema | undefined) => {
		const old = members.methods.get(member);
		if (!old) throw new Error(`${path}: no method "${member}"`);
		members.methods.set(member, {
			args: args === undefined ? old.args : snapshotArguments(args, `${at(member, "method")}.args`),
			result: result === undefined ? old.result : snapshotSchema(result, `${at(member, "method")}.result`),
		});
		if (args !== undefined) changes.push([member, "args"]);
		if (result !== undefined) changes.push([member, "result"]);
		return checked();
	};
	const keyed = (add: boolean, member: string, schema: TSchema, key?: KindShape) => {
		if (data.kind === "remote") throw new Error(`${at(member, "keyed")}: keyed members are only in local contracts`);
		if (add) newMember(member, "keyed");
		else if (!members.keyed.has(member)) throw new Error(`${at(member, "keyed")}: no such keyed member`);
		members.keyed.set(member, keyedSnapshot(schema, key, at(member, "keyed")));
		changes.push([member, "keyed"]);
		return checked();
	};
	const remove = (kind: "state" | "methods" | "events" | "keyed", member: string) => {
		const singular = kind === "methods" ? "method" : kind === "events" ? "event" : kind;
		if (!members[kind].delete(member))
			throw new Error(
				singular === "method"
					? `${path}: no method "${member}"`
					: `${at(member, singular)}: no such ${singular} member`,
			);
		grantable.delete(member);
		return editor;
	};
	const editor = {
		state: (name: string, schema: TSchema) => state(false, name, schema),
		addState: (name: string, schema: unknown) => state(true, name, schema),
		removeState: (name: string) => remove("state", name),
		args: (name: string, schema: TSchema) => method(name, schema, undefined),
		result: (name: string, schema: TSchema) => method(name, undefined, schema),
		method,
		addMethod(name: string, args: TSchema | Grantable<Method>, result?: TSchema) {
			newMember(name, "method");
			const value = unmark(name, "method", args instanceof Grantable ? args : new Method(args, result!));
			if (!(value instanceof Method)) throw new Error(`${at(name, "method")}: expected grantable(method(...))`);
			members.methods.set(name, readMethod(value, at(name, "method")));
			changes.push([name, "args"], [name, "result"]);
			return checked();
		},
		removeMethod: (name: string) => remove("methods", name),
		event: (name: string, schema: TSchema) => event(false, name, schema),
		addEvent: (name: string, schema: unknown) => event(true, name, schema),
		removeEvent: (name: string) => remove("events", name),
		keyed: (name: string, schema: TSchema, key?: KindShape) => keyed(false, name, schema, key),
		addKeyed: (name: string, schema: TSchema, key?: KindShape) => keyed(true, name, schema, key),
		removeKeyed: (name: string) => remove("keyed", name),
		admission(schema: TSchema) {
			if (data.kind === "local") throw new Error(`${path}.admission: only a remote contract has an admission`);
			admission = admissionSnapshot(schema, `${path}.admission`);
			return editor;
		},
	};
	editWith(editor as unknown as Editor<ShapeOf<C>["kind"], CurrentMembers<C>, never>, edit, `${path}: evolve`);
	return createContract({
		...data,
		admission,
		kinds,
		versions: [
			...data.versions,
			materialize(data.kind, data.params, version, members, grantable, [...data.flags.keys()], changes),
		],
	});
}
