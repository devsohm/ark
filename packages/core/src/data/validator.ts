import { coreMetrics } from "../telemetry/instrumentation.ts";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import type { TLocalizedValidationError } from "typebox/error";
import { ResetExternal, ResetFunctions } from "typebox/schema";
import { Settings } from "typebox/system";
import { Value } from "typebox/value";
import type { Context } from "@ark/core/context";
import type { BytesMarker, TSchema } from "../contracts/schema.ts";
import { invalid } from "./errors.ts";

type Owner = { readonly schema: TSchema };
type ValidationError = { readonly path: string; readonly message: string };
export type Validator = {
	readonly check: (value: unknown) => boolean;
	readonly errors: (value: unknown) => ValidationError[];
};
const compiled = new WeakMap<Owner, Validator>();
type ArrayCheck = { readonly offset: number; validator?: ReturnType<typeof Compile> };
const ARRAY_GUARD_SUFFIX = "/allOf/0";

function indexedCopy(value: unknown[]): unknown[] {
	return Array.from({ length: value.length }, (_, index) => value[index]);
}
function compileSchema(schema: TSchema, context: Record<string, TSchema> = {}): ReturnType<typeof Compile> {
	try {
		return Compile(context, schema);
	} finally {
		ResetFunctions();
		ResetExternal();
	}
}

function receivedType(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	if (value instanceof Uint8Array) return "bytes";
	if (typeof value === "number")
		return Number.isInteger(value) ? "integer" : Number.isFinite(value) ? "number" : String(value);
	return typeof value;
}

function diagnostic(error: TLocalizedValidationError, value: unknown): ValidationError[] {
	const path = error.instancePath;
	if (error.keyword === "required")
		return error.params.requiredProperties.map((property) => ({
			path: `${path}/${property.replaceAll("~", "~0").replaceAll("/", "~1")}`,
			message: "missing",
		}));
	let message = error.message;
	if (error.keyword === "type")
		message = `expected ${[error.params.type].flat().join(" or ")}, got ${receivedType(Value.Pointer.Get(value, path))}`;
	else if (error.keyword === "~refine") message = error.params.message;
	else if (error.keyword === "boolean")
		message = error.schemaPath.endsWith("/additionalProperties") ? "unknown field" : "no value is allowed here";
	else if (
		["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"].includes(error.keyword) &&
		"limit" in error.params
	) {
		const unit = error.keyword.endsWith("Length")
			? "characters"
			: error.keyword.endsWith("Items")
				? "items"
				: "properties";
		message = `expected at ${error.keyword.startsWith("min") ? "least" : "most"} ${error.params.limit} ${unit}`;
	} else if (
		["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"].includes(error.keyword) &&
		"comparison" in error.params &&
		"limit" in error.params
	)
		message = `expected ${error.params.comparison} ${error.params.limit}`;
	else if (error.keyword === "pattern") message = `expected to match ${error.params.pattern}`;
	else if (error.keyword === "multipleOf") message = `expected a multiple of ${error.params.multipleOf}`;
	else if (error.keyword === "uniqueItems") message = "expected unique items";
	else if (error.keyword === "const") message = `expected ${JSON.stringify(error.params.allowedValue)}`;
	else if (error.keyword === "enum") message = `expected one of ${listed(error.params.allowedValues)}`;
	return [{ path, message }];
}

function listed(values: unknown[]): string {
	const json = JSON.stringify(values.slice(0, 20));
	return values.length <= 20 ? json : `${json.slice(0, -1)}, ... and ${values.length - 20} more]`;
}

const keywordOrder = [
	"type",
	"enum",
	"const",
	"minLength",
	"maxLength",
	"pattern",
	"~refine",
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"required",
	"properties",
	"patternProperties",
	"additionalProperties",
	"minProperties",
	"maxProperties",
	"items",
	"prefixItems",
	"additionalItems",
	"minItems",
	"maxItems",
	"uniqueItems",
	"allOf",
	"anyOf",
];
function schemaAt(root: TSchema, pointer: string): unknown {
	let node: unknown = root,
		scope: object = root;
	const keys =
		pointer === "#"
			? []
			: pointer
					.slice(2)
					.split("/")
					.map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
	for (const key of [...keys, undefined]) {
		const seen = new Set<object>();
		while (typeof node === "object" && node !== null && !seen.has(node)) {
			if (typeof Reflect.get(node, "$id") === "string") scope = node;
			const ref: unknown = Reflect.get(node, "$ref");
			if (typeof ref !== "string" || (ref !== "#" && !ref.startsWith("#/"))) break;
			seen.add(node);
			node = ref === "#" ? scope : Value.Pointer.Get(scope, decodeURIComponent(ref.slice(1)));
		}
		if (key === undefined) return node;
		node = typeof node === "object" && node !== null ? Reflect.get(node, key) : undefined;
	}
}
function order(error: TLocalizedValidationError, schema: TSchema): number[] {
	const segments =
		error.schemaPath === "#"
			? []
			: error.schemaPath
					.slice(2)
					.split("/")
					.map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
	let names = false;
	const ranks: number[] = [];
	for (const [index, key] of [...segments, error.keyword].entries()) {
		const prefix = segments.slice(0, index).map((segment) => segment.replaceAll("~", "~0").replaceAll("/", "~1"));
		const node = schemaAt(schema, index ? `#/${prefix.join("/")}` : "#");
		const keys = typeof node === "object" && node !== null ? Object.keys(node) : [];
		const rank = Array.isArray(node) ? Number(key) : names ? keys.indexOf(key) : keywordOrder.indexOf(key);
		ranks.push(rank < 0 ? keywordOrder.length : rank);
		names = ["properties", "patternProperties", "$defs"].includes(key);
	}
	return ranks;
}
function properties(schema: unknown): object {
	if (typeof schema !== "object" || schema === null) return {};
	if ("allOf" in schema && Array.isArray(schema.allOf))
		return Object.fromEntries(schema.allOf.flatMap((child: unknown) => Object.entries(properties(child))));
	if (!("properties" in schema)) return {};
	return typeof schema.properties === "object" && schema.properties !== null ? schema.properties : {};
}
function unionTag(branches: unknown[], input: unknown): { key: string; values: unknown[]; index: number } | undefined {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return;
	for (const key of Object.keys(properties(branches[0]))) {
		const values = branches.map((branch) => {
			const field: unknown = Reflect.get(properties(branch), key);
			return typeof field === "object" && field !== null && Object.hasOwn(field, "const")
				? Reflect.get(field, "const")
				: undefined;
		});
		if (
			values.some((value) => value === undefined || (value !== null && typeof value === "object")) ||
			new Set(values).size !== values.length
		)
			continue;
		return { key, values, index: values.indexOf(Reflect.get(input, key)) };
	}
}
function explained(
	validator: ReturnType<typeof Compile>,
	value: unknown,
	arrays: WeakMap<TSchema, ArrayCheck>,
): ValidationError[] {
	const schema = validator.Type();
	const compare = (a: TLocalizedValidationError, b: TLocalizedValidationError): number => {
		const left = a.instancePath.split("/"),
			right = b.instancePath.split("/");
		for (let index = 1; index < Math.min(left.length, right.length); index++) {
			if (left[index] === right[index]) continue;
			if (Array.isArray(Value.Pointer.Get(value, left.slice(0, index).join("/"))))
				return Number(left[index]) - Number(right[index]);
			break;
		}
		return compareOrder(order(a, schema), order(b, schema));
	};
	const maximum = Settings.Get().maxErrors;
	let errors: TLocalizedValidationError[];
	try {
		// Truncation can discard the union summary needed to choose an alternative.
		Settings.Set({ maxErrors: Infinity });
		errors = validator.Errors(value).flatMap((error) => {
			const array = error.keyword === "~refine" ? arrays.get(schemaAt(schema, error.schemaPath) as TSchema) : undefined;
			if (!array) return [error];
			const input = Value.Pointer.Get(value, error.instancePath) as unknown[];
			const parent = error.schemaPath.slice(0, -ARRAY_GUARD_SUFFIX.length);
			return array
				.validator!.Errors(indexedCopy(input))
				.filter((item) => {
					const index = Number(item.instancePath.split("/")[1]);
					return item.instancePath.startsWith("/") && index >= array.offset && !(index in input);
				})
				.map((item) => ({
					...item,
					instancePath: error.instancePath + item.instancePath,
					schemaPath: parent + item.schemaPath.slice(1),
				}));
		});
	} finally {
		Settings.Set({ maxErrors: maximum });
	}
	for (const summary of errors) {
		if (summary.keyword !== "anyOf") continue;
		const prefix = `${summary.schemaPath}/anyOf/`;
		// Array items share a schema path, but each item chooses its own alternative.
		const within = (error: TLocalizedValidationError) =>
			error.instancePath === summary.instancePath || error.instancePath.startsWith(`${summary.instancePath}/`);
		const alternatives = Reflect.get(schemaAt(schema, summary.schemaPath) as object, "anyOf") as unknown[];
		const branches = alternatives.map((_, index) => schemaAt(schema, `${summary.schemaPath}/anyOf/${index}`));
		const input: unknown = Value.Pointer.Get(value, summary.instancePath);
		const tag = unionTag(branches, input);
		if (tag?.index === -1) {
			errors = errors.filter((error) => error !== summary && (!within(error) || !error.schemaPath.startsWith(prefix)));
			errors.push({
				...summary,
				instancePath: `${summary.instancePath}/${tag.key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
				message: `expected one of ${listed(tag.values)}`,
			});
			continue;
		}
		let selected = tag?.index ?? -1,
			declared = -1,
			depth = -1;
		if (!tag)
			for (const [index, branch] of branches.entries()) {
				const path = `${prefix}${index}`;
				const failures = errors.filter(
					(error) => within(error) && (error.schemaPath === path || error.schemaPath.startsWith(`${path}/`)),
				);
				if (!failures.length) continue;
				const fields = properties(branch);
				const count =
					typeof input === "object" && input !== null
						? Object.keys(input).filter((key) => Object.hasOwn(fields, key)).length
						: 0;
				const first = failures.toSorted(compare)[0];
				const pathLength = diagnostic(first, value)[0].path.length;
				if (count > declared || (count === declared && pathLength > depth)) {
					selected = index;
					declared = count;
					depth = pathLength;
				}
			}
		if (selected >= 0)
			errors = errors.filter(
				(error) =>
					error !== summary &&
					(!within(error) ||
						!error.schemaPath.startsWith(prefix) ||
						error.schemaPath === `${prefix}${selected}` ||
						error.schemaPath.startsWith(`${prefix}${selected}/`)),
			);
	}
	return errors
		.filter((error) => error.keyword !== "additionalProperties")
		.toSorted(compare)
		.flatMap((error) => diagnostic(error, value));
}
function compareOrder(a: number[], b: number[]): number {
	for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
	return a.length - b.length;
}

function guardedReference(root: TSchema, reference: string): string {
	// Object and array guards insert an allOf branch; fragments still name the declaration's schema.
	const path: string[] = [];
	let node: unknown = root;
	for (const segment of decodeURIComponent(reference.slice(2)).split("/")) {
		const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
		if (typeof node === "object" && node !== null) {
			if (["object", "array"].includes(Reflect.get(node, "type")) && key !== "$id" && key !== "$defs")
				path.push("allOf", "1");
			node = Reflect.get(node, key);
		} else node = undefined;
		path.push(segment);
	}
	return `#/${path.map(encodeURIComponent).join("/")}`;
}

function validationSchema(schema: TSchema, arrays: WeakMap<TSchema, ArrayCheck>, root: TSchema = schema): TSchema {
	if (typeof schema !== "object" || schema === null) return schema;
	const scope = typeof Reflect.get(schema, "$id") === "string" ? schema : root;
	const reference: unknown = Reflect.get(schema, "$ref");
	if (
		typeof reference === "string" &&
		reference.startsWith("#/") &&
		Value.Pointer.Get(scope, decodeURIComponent(reference.slice(1))) === undefined
	) {
		const base = new URL(
			Reflect.get(scope, "$id") ?? "https://json-schema.invalid/root.json",
			"https://json-schema.invalid/root.json",
		);
		throw new Error(`Unresolved $ref ${reference} in ${base.href}`);
	}
	const descriptors = Object.getOwnPropertyDescriptors(schema);
	for (const descriptor of Object.values(descriptors)) {
		descriptor.configurable = true;
		if ("value" in descriptor) descriptor.writable = true;
	}
	const result = Object.defineProperties({}, descriptors);
	Reflect.deleteProperty(result, "format");
	if (typeof reference === "string" && reference.startsWith("#/"))
		Reflect.set(result, "$ref", guardedReference(scope, reference));
	for (const key of ["items", "additionalItems", "additionalProperties"]) {
		const child: TSchema | TSchema[] | undefined = Reflect.get(schema, key);
		if (child !== undefined)
			Reflect.set(
				result,
				key,
				Array.isArray(child)
					? child.map((item) => validationSchema(item, arrays, scope))
					: validationSchema(child, arrays, scope),
			);
	}
	for (const key of ["anyOf", "allOf", "prefixItems"]) {
		const children: TSchema[] | undefined = Reflect.get(schema, key);
		if (children !== undefined)
			Reflect.set(
				result,
				key,
				children.map((child) => validationSchema(child, arrays, scope)),
			);
	}
	for (const key of ["properties", "patternProperties", "$defs"]) {
		const fields: Record<string, TSchema> | undefined = Reflect.get(schema, key);
		if (fields !== undefined)
			Reflect.set(
				result,
				key,
				Object.fromEntries(
					Object.entries(fields).map(([name, child]) => [name, validationSchema(child, arrays, scope)]),
				),
			);
	}
	if (Reflect.get(schema, "type") === "bytes") {
		const marker = schema as BytesMarker,
			minimum = marker.minLength ?? 0,
			maximum = marker.maxLength ?? Infinity;
		Reflect.deleteProperty(result, "minLength");
		Reflect.deleteProperty(result, "maxLength");
		return Type.Refine(
			result,
			(value: unknown) => value instanceof Uint8Array && value.length >= minimum && value.length <= maximum,
			(value: unknown) =>
				!(value instanceof Uint8Array)
					? `expected bytes, got ${receivedType(value)}`
					: value.length < minimum
						? `expected at least ${minimum} bytes`
						: `expected at most ${maximum} bytes`,
		);
	}
	if (Reflect.get(schema, "type") === "object") {
		// Count-only validation can mistake an inherited required field plus an extra own field for an exact match.
		Reflect.set(result, "patternProperties", Reflect.get(result, "patternProperties") ?? {});
		// Run the byte guard first so object-field errors cannot hide the received type.
		return scopedGuard(
			result,
			Type.Refine(
				Type.Unknown(),
				(value: unknown) => !(value instanceof Uint8Array),
				() => "expected object, got bytes",
			),
		);
	}
	if (Reflect.get(schema, "type") === "array") {
		const items: unknown = Reflect.get(result, "items"),
			prefix: unknown = Reflect.get(result, "prefixItems");
		const array: ArrayCheck = {
			offset: Array.isArray(items) ? items.length : Array.isArray(prefix) ? prefix.length : 0,
		};
		// TypeBox's item loop skips holes. Recheck only those arrays through an indexed copy;
		// unconstrained items still accept undefined, and callers' arrays remain untouched.
		const guard = Type.Refine(Type.Unknown(), (value: unknown) => {
			if (!Array.isArray(value)) return true;
			for (let index = array.offset; index < value.length; index++)
				if (!(index in value)) return array.validator!.Check(indexedCopy(value));
			return true;
		});
		arrays.set(guard, array);
		return scopedGuard(result, guard);
	}
	return result;
}

function scopedGuard(schema: TSchema, guard: TSchema): TSchema {
	const guarded = { allOf: [guard, schema] };
	for (const key of ["$id", "$defs"]) {
		if (Object.hasOwn(schema, key)) {
			Reflect.set(guarded, key, Reflect.get(schema, key));
			Reflect.deleteProperty(schema, key);
		}
	}
	return guarded;
}

function compileArrays(schema: TSchema, arrays: WeakMap<TSchema, ArrayCheck>): void {
	if (typeof schema !== "object") return;
	const uri = new URL(
		Reflect.get(schema, "$id") ?? "https://json-schema.invalid/root.json",
		"https://json-schema.invalid/root.json",
	);
	uri.hash = "";
	const visit = (node: unknown, pointer: string): void => {
		if (typeof node !== "object" || node === null) return;
		const array = arrays.get(node as TSchema);
		if (array) {
			const parent = pointer.slice(0, -ARRAY_GUARD_SUFFIX.length);
			array.validator = compileSchema({ $ref: uri.href + (parent ? `#${parent}` : "") }, { [uri.href]: schema });
		}
		for (const [key, value] of Object.entries(node))
			visit(value, `${pointer}/${encodeURIComponent(key.replaceAll("~", "~0").replaceAll("/", "~1"))}`);
	};
	visit(schema, "");
}

export function validatorFor(owner: Owner, context: Context): Validator {
	const existing = compiled.get(owner);
	if (existing) return existing;
	coreMetrics(context.telemetry.metrics).counter("objects.data.compilations").add(1);
	const arrays = new WeakMap<TSchema, ArrayCheck>();
	const schema = validationSchema(owner.schema, arrays);
	const validator = compileSchema(schema);
	compileArrays(schema, arrays);
	const checked: Validator = {
		check: (value) => validator.Check(value),
		errors: (value) => explained(validator, value, arrays),
	};
	compiled.set(owner, checked);
	return checked;
}
export function check(
	validator: Validator,
	value: unknown,
	reason: "args" | "params" | "host_address",
	context: Context,
): void {
	coreMetrics(context.telemetry.metrics).counter("objects.data.validations").add(1);
	if (validator.check(value)) return;
	coreMetrics(context.telemetry.metrics).counter("objects.data.walks").add(1);
	const error = validator.errors(value)[0]!,
		path = error.path || "/";
	throw invalid(reason, `${reason}${path === "/" ? "" : path}: ${error.message}`, { path });
}
