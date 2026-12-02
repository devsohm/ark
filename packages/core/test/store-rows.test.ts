import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { bool, int, obj, opt, str } from "../src/contracts/index.ts";
import { Claims } from "../src/store/claims.ts";
import { describeColumns } from "../src/store/columns.ts";
import { json } from "../src/store/json-column.ts";
import { RowCodec } from "../src/store/rows.ts";

describe("stored rows", () => {
	it.each([
		{ label: "null", input: null },
		{ label: "array", input: [] },
		{ label: "scalar", input: 1 },
		{ label: "missing required field", input: { enabled: true, meta: {} } },
		{ label: "non-string ID", input: { id: 1, enabled: true, meta: {} } },
		{ label: "non-boolean flag", input: { id: "a", enabled: "true", meta: {} } },
		{ label: "function JSON", input: { id: "a", enabled: true, meta: () => null } },
		{ label: "symbol JSON", input: { id: "a", enabled: true, meta: Symbol("not-json") } },
		{
			label: "refused JSON serialization",
			input: {
				id: "a",
				enabled: true,
				meta: {
					toJSON() {
						throw "serialization refused";
					},
				},
			},
		},
	])("rejects a $label row without affecting the next valid write", ({ input }) => {
		const rows = new RowCodec(
			describeColumns({ id: str(), enabled: bool(), meta: json(obj({ n: int() }), { version: 1 }) }, "checked-rows"),
			["id"],
			"checked-rows",
		);
		expect(() => rows.put(input, 1)).toThrow(expect.objectContaining({ code: "invalid", reason: "args" }));
		expect(rows.put({ id: "next", enabled: true, meta: { n: 2 } }, 1)).toEqual({
			params: ["next", 1, '{"n":2}', 1, 1],
			row: { id: "next", enabled: true, meta: { n: 2 } },
			columns: { meta: 1 },
			id: '["next"]',
		});
	});
	it("requires a positive, safe integer when declaring a JSON column version", () => {
		for (const version of [-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])
			expect(() => json(str(), { version })).toThrow(`json(...): version ${version} is not a positive integer`);
		for (const version of [1, Number.MAX_SAFE_INTEGER]) expect(json(str(), { version }).json.version).toBe(version);
	});
	it("refuses unavailable JSON migrations and validates older cells without changing their stored text", () => {
		const text = '{"n":3}',
			column = json(obj({ n: int() }), { version: 2 }).json;
		expect(column.read(text, 2, "notes.meta", context)).toEqual({ n: 3 });
		expect(() => column.read(text, 1, "notes.meta", context)).toThrow(
			expect.objectContaining({ code: "unavailable", message: "notes.meta: no migrate from version 1 to 2" }),
		);
		expect(() => column.read(text, 3, "notes.meta", context)).toThrow(
			expect.objectContaining({ code: "unavailable", message: "notes.meta: stored at version 3, newer than 2" }),
		);
		const from: number[] = [],
			migrated = json(obj({ n: int() }), {
				version: 2,
				migrate(_old, version) {
					from.push(version);
					return { n: 0.5 };
				},
			}).json;
		expect(migrated.read(text, 2, "notes.meta", context)).toEqual({ n: 3 });
		expect(from).toEqual([]);
		expect(() => migrated.read(text, 1, "notes.meta", context)).toThrow(
			expect.objectContaining({
				code: "unavailable",
				message: "notes.meta: migrate from version 1 does not match the schema",
			}),
		);
		expect(from).toEqual([1]);
		expect(JSON.parse(text)).toEqual({ n: 3 });
	});
	it("preserves thrown migration causes and leaves an absent cause absent", () => {
		for (const cause of [undefined, null, false, 0, "bad", new Error("migration failed")]) {
			const column = json(str(), {
				version: 2,
				migrate() {
					throw cause;
				},
			});
			let failure: unknown;
			try {
				column.json.read('"old"', 1, "notes.title", context);
			} catch (error) {
				failure = error;
			}
			expect(failure).toMatchObject({ code: "unavailable", message: "notes.title: migrate from version 1 threw" });
			if (!(failure instanceof Error)) throw new Error("Expected a migration error");
			expect(Object.hasOwn(failure, "cause")).toBe(cause !== undefined);
			expect(failure.cause).toBe(cause);
		}
	});
	it("encodes rows and keys consistently and decodes optional, boolean and JSON cells", () => {
		const columns = describeColumns(
			{
				id: str(),
				count: int({ default: 3 }),
				enabled: bool(),
				note: opt(str()),
				meta: json(obj({ n: int() }), { version: 2 }),
			},
			"items",
		);
		const rows = new RowCodec(columns, ["id"], "items");
		const encoded = rows.put({ id: "item", enabled: true, meta: { n: 2 } }, 4);
		expect(encoded.params).toEqual(["item", 3, 1, null, '{"n":2}', 2, 4]);
		expect(encoded.row).toEqual({
			id: "item",
			count: 3,
			enabled: true,
			meta: { n: 2 },
		});
		expect(encoded.columns).toEqual({ meta: 2 });
		expect(encoded.id).toBe(rows.key({ id: "item" }, "get").id);
		expect(
			rows.decode(
				{
					id: "item",
					count: 3,
					enabled: 0,
					note: null,
					meta: '{"n":2}',
					meta$v: 2,
				},
				context,
			),
		).toEqual({ id: "item", count: 3, enabled: false, meta: { n: 2 } });
	});
	it("rejects malformed writes during staging, without schema-walking valid JSON cells", () => {
		const rows = new RowCodec(
			describeColumns({ id: str(), meta: json(obj({ n: int() }), { version: 1 }) }, "items"),
			["id"],
			"items",
		);
		expect(() => rows.put({ id: "a", meta: {}, extra: 1 }, 1)).toThrow('unknown column "extra"');
		expect(() => rows.put({ id: "a\0", meta: {} }, 1)).toThrow("NUL");
		expect(() => rows.key({}, "get")).toThrow("is missing");
		expect(() => rows.put({ id: "a", meta: { n: 1n } }, 1)).toThrow(
			expect.objectContaining({ code: "invalid", reason: "args" }),
		);
		expect(rows.put({ id: "a", meta: {} }, 1).params).toEqual(["a", "{}", 1, 1]);
	});
	it("claims tables and document namespaces by owner and releases all of one owner's claims", () => {
		const claims = new Claims();
		const one = { label: "one" },
			two = { label: "two" };
		claims.table("app:items", one);
		claims.documents("app", "session", one);
		expect(() => claims.table("app:items", two)).toThrow("claimed by one");
		claims.release(one);
		claims.table("app:items", two);
		const unlock = claims.lock();
		expect(() => claims.documents("app", "session", two)).toThrow("while a batch applies");
		unlock();
		claims.release(two);
		expect(claims.held).toBe(false);
	});
});
