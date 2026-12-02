import { coreMetrics } from "../telemetry/instrumentation.ts";
import type { Context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import { invalid } from "./errors.ts";

export type Principal = { readonly kind: string; readonly [field: string]: JsonValue };
export type PrincipalKeyFunction<P extends Principal = Principal> = (principal: P) => string;
const keys = new WeakMap<Principal, WeakMap<object, string>>();
const defaultKey = {};
const serialized = new WeakMap<Principal, string>();
export function principalJson(principal: Principal, context: Context): string {
	const cached = serialized.get(principal);
	if (cached !== undefined) return cached;
	coreMetrics(context.telemetry.metrics).counter("objects.data.walks").add(1);
	const value = JSON.stringify(principal);
	serialized.set(principal, value);
	return value;
}
export function principalKey<P extends Principal>(
	principal: P,
	context: Context,
	customKey?: PrincipalKeyFunction<P>,
): string {
	let cached = keys.get(principal);
	if (!cached) keys.set(principal, (cached = new WeakMap()));
	const identity = customKey ?? defaultKey;
	let key = cached.get(identity);
	if (key === undefined) {
		key = customKey ? customKey(principal) : canonicalJson(principal, context);
		cached.set(identity, key);
	}
	return key;
}
export function canonicalJson(value: JsonValue, context: Context): string {
	return canonical(value, context, false);
}
export function canonicalJsonOnly(value: unknown, context: Context): string {
	return canonical(value, context, true);
}
function refuseJson(what: string): never {
	throw invalid("args", `a query's arguments are JSON only, not ${what}`);
}
function primitive(value: unknown, strict: boolean): void {
	if (!strict || value === null || typeof value === "boolean" || typeof value === "string") return;
	if (typeof value !== "number" || !Number.isFinite(value))
		refuseJson(typeof value === "function" ? "a function" : String(value));
}
function jsonProperties(value: object): void {
	if (Array.isArray(value)) {
		const keys = Reflect.ownKeys(value);
		if (Object.getPrototypeOf(value) !== Array.prototype) refuseJson("an array of a class");
		if (keys.length !== value.length + 1 || keys.some((key) => typeof key !== "string"))
			refuseJson("an array with other properties than its items");
		for (let index = 0; index < value.length; index++) dataProperty(value, String(index));
	} else {
		const prototype: object | null = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null)
			refuseJson(value instanceof Uint8Array ? "bytes" : "an object of a class");
		for (const key of Reflect.ownKeys(value)) {
			if (typeof key === "symbol") refuseJson("a symbol key");
			dataProperty(value, key);
		}
	}
}
function dataProperty(value: object, key: string): void {
	const property = Object.getOwnPropertyDescriptor(value, key);
	if (!property?.enumerable || !("value" in property)) refuseJson(`a property "${key}" that is no enumerable data`);
}
function canonical(value: unknown, context: Context, strict: boolean): string {
	coreMetrics(context.telemetry.metrics).counter("objects.data.walks").add(1);
	if (value === null || typeof value !== "object") {
		primitive(value, strict);
		return JSON.stringify(value)!;
	}
	type Work =
		| { kind: "value"; value: unknown; objectField: boolean }
		| { kind: "text"; text: string }
		| { kind: "leave"; value: object };
	const stack: Work[] = [{ kind: "value", value, objectField: false }],
		output: string[] = [];
	const ancestors = strict ? new Set<object>() : undefined;
	while (stack.length) {
		const item = stack.pop()!;
		if (item.kind === "text") {
			output.push(item.text);
			continue;
		}
		if (item.kind === "leave") {
			ancestors!.delete(item.value);
			continue;
		}
		const current = item.value;
		if (current === null || typeof current !== "object") {
			primitive(current, strict);
			const text = JSON.stringify(current);
			output.push(item.objectField ? `${text}` : (text ?? ""));
			continue;
		}
		if (ancestors) {
			jsonProperties(current);
			if (ancestors.has(current)) refuseJson("a cycle");
			ancestors.add(current);
			stack.push({ kind: "leave", value: current });
		}
		const array = Array.isArray(current);
		output.push(array ? "[" : "{");
		stack.push({ kind: "text", text: array ? "]" : "}" });
		const fields = array ? Array.from({ length: current.length }, (_, i) => String(i)) : Object.keys(current).sort();
		for (let index = fields.length - 1; index >= 0; index--) {
			const key = fields[index]!;
			if (index < fields.length - 1) stack.push({ kind: "text", text: "," });
			stack.push({
				kind: "value",
				value: array ? current[Number(key)] : (current as Record<string, unknown>)[key],
				objectField: !array,
			});
			if (!array) stack.push({ kind: "text", text: `${JSON.stringify(key)}:` });
		}
	}
	return output.join("");
}
