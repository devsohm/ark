import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { bool, int, str } from "../src/contracts/index.ts";
import type { SqliteValue } from "../src/sqlite/index.ts";
import { defineColumns } from "../src/store/column-set.ts";
import { and, eq, exists, inArray, or, prefix, type WhereNode } from "../src/store/expression.ts";
import { query, Query } from "../src/store/query.ts";
import { ReadPlan, type Range, type ShapeSlot } from "../src/store/read-plan.ts";
import type { Statement } from "../src/store/sql.ts";
import { defineTable } from "../src/store/table.ts";

const entries = defineTable("entries", {
	version: 1,
	columns: { group: str(), item: str() },
	key: ["group", "item"],
});

function fixture() {
	const db = new DatabaseSync(":memory:");
	db.exec('CREATE TABLE entries ("group" TEXT, item TEXT, PRIMARY KEY ("group", item)) STRICT, WITHOUT ROWID');
	const insert = db.prepare("INSERT INTO entries VALUES (?, ?)");
	for (let at = 0; at < 3_000; at++) insert.run("large", String(at).padStart(5, "0"));
	const groups = ["large"];
	for (let at = 0; at < 40; at++) {
		const group = `small${String(at).padStart(3, "0")}`;
		groups.push(group);
		for (const item of ["a", "b", "c"]) insert.run(group, item);
	}
	let visits = 0;
	db.function("count_visit", { deterministic: false }, () => {
		visits++;
		return 1;
	});
	const read = (statement: Statement) =>
		db.prepare(statement.sql.replaceAll(" AS t WHERE ", " AS t WHERE count_visit() AND ")).all(...statement.params);
	return {
		db,
		groups,
		read,
		visits: () => visits,
		plan: (q: Query) => new ReadPlan(q, "entries", {}, "rows", new Map()),
		pages(plan: ReadPlan) {
			let after: SqliteValue[] | undefined;
			let count = 0;
			let pages = 0;
			do {
				const page = read(plan.select({ after, limit: 100 }));
				count += page.length;
				pages++;
				const last = page.at(-1);
				after = page.length === 100 ? plan.order.columns.map((name) => last![name] as SqliteValue) : undefined;
			} while (after !== undefined);
			return { count, pages };
		},
	};
}

it("seeks past a cursor inside a fixed key instead of rescanning previous pages", () => {
	const f = fixture();
	try {
		for (const direction of ["asc", "desc"] as const) {
			const plan = f.plan(
				query(entries)
					.where((row) => eq(row.group, "large"))
					.orderBy((row) => row.group, direction),
			);
			const before = f.visits();
			const { count, pages } = f.pages(plan);
			expect(count).toBe(3_000);
			expect(f.visits() - before).toBeLessThanOrEqual(count + 2 * pages);
		}
	} finally {
		f.db.close();
	}
});

it("lets a cursor seek take precedence over a prefix filter on the same index", () => {
	const f = fixture();
	try {
		const plan = f.plan(query(entries).where((row) => and(eq(row.group, "large"), prefix(row.item, "0"))));
		const { count, pages } = f.pages(plan);
		expect(count).toBe(3_000);
		expect(f.visits()).toBeLessThanOrEqual(count + 2 * pages);
		const bounded = f.read(plan.select({ through: ["large", "00009"], limit: -1 }));
		expect(bounded.map((row) => row.item)).toEqual(Array.from({ length: 10 }, (_, at) => String(at).padStart(5, "0")));
	} finally {
		f.db.close();
	}
});

it("seeks within the cursor key and then the remaining listed keys in either direction", () => {
	const f = fixture();
	try {
		for (const direction of ["asc", "desc"] as const) {
			const plan = f.plan(
				query(entries)
					.where((row) => inArray(row.group, f.groups))
					.orderBy((row) => row.group, direction),
			);
			const before = f.visits();
			const { count, pages } = f.pages(plan);
			expect(count).toBe(3_120);
			expect(f.visits() - before).toBeLessThanOrEqual(count + 2 * pages);
		}
	} finally {
		f.db.close();
	}
});

it("preserves full and partial cursor bounds, foreign filter cursors, probes and counts", () => {
	const f = fixture();
	try {
		f.db.exec("DELETE FROM entries");
		const insert = f.db.prepare("INSERT INTO entries VALUES (?, ?)");
		const rows = [
			["a", "0"],
			["a", "1"],
			["b", "0"],
			["b", "1"],
			["b", "2"],
			["c", "0"],
			["c", "1"],
			["d", "0"],
		];
		for (const row of rows) insert.run(...row);
		const cases = [
			{ q: query(entries).where((row) => eq(row.group, "b")), match: ([g]) => g === "b" },
			{ q: query(entries).where((row) => inArray(row.group, ["a", "b", "d", "d"])), match: ([g]) => g !== "c" },
			{
				q: query(entries).where((row) => and(and(inArray(row.group, ["a", "b", "d", "d"])))),
				match: ([g]) => g !== "c",
			},
			{ q: query(entries).where((row) => inArray(row.group, ["b"])), match: ([g]) => g === "b" },
			{ q: query(entries).where((row) => inArray(row.group, [])), match: () => false },
			{
				q: query(entries).where((row) => and(inArray(row.group, ["b", "c"]), inArray(row.item, ["0", "1"]))),
				match: ([g, i]) => (g === "b" || g === "c") && i !== "2",
			},
			{
				q: query(entries).where((row) => and(inArray(row.item, ["0", "2"]), inArray(row.group, ["b", "c"]))),
				match: ([g, i]) => (g === "b" || g === "c") && i !== "1",
			},
			{
				q: query(entries).where((row) => and(inArray(row.group, ["b", "c"]), eq(row.item, "1"))),
				match: ([g, i]) => (g === "b" || g === "c") && i === "1",
			},
			{
				q: query(entries).where((row) => and(eq(row.group, "b"), eq(row.item, "1"))),
				match: ([g, i]) => g === "b" && i === "1",
			},
			{
				q: query(entries).where((row) => or(eq(row.group, "b"), eq(row.item, "1"))),
				match: ([g, i]) => g === "b" || i === "1",
			},
		] satisfies { q: Query; match: (row: string[]) => boolean }[];
		const positions = [undefined, [], [""], ["a"], ["b"], ["b", "0"], ["b", "1"], ["b", "9"], ["c", "1"], ["d"], ["e"]];
		const compare = (row: string[], bound: readonly SqliteValue[]): number => {
			for (let at = 0; at < bound.length; at++) {
				if (row[at] !== bound[at]) return row[at]! < (bound[at] as string) ? -1 : 1;
			}
			return 0;
		};
		for (const { q, match } of cases) {
			for (const direction of ["asc", "desc"] as const) {
				const plan = f.plan(q.orderBy((row) => row.group, direction));
				const sign = direction === "asc" ? 1 : -1;
				const all = rows.filter(match).sort((a, b) => sign * compare(a, b));
				expect(f.db.prepare(plan.count().sql).get(...plan.count().params)?.count).toBe(all.length);
				for (const after of positions)
					for (const through of positions) {
						const range: Range = { after, through, limit: -1 };
						const expected = all.filter(
							(row) =>
								(after === undefined || sign * compare(row, after) > 0) &&
								(through === undefined || sign * compare(row, through) <= 0),
						);
						const actual = f.read(plan.select(range)).map((row) => [row.group, row.item]);
						expect({ direction, after, through, actual }).toEqual({ direction, after, through, actual: expected });
						const probe = plan.probe(range, ["group", "item"], ["b", "1"]);
						expect(f.read(probe).length > 0).toBe(expected.some(([g, i]) => g === "b" && i === "1"));
					}
			}
		}
	} finally {
		f.db.close();
	}
});

it("binds each list term consistently when array objects are shared or a plan shape is reused", () => {
	const f = fixture();
	try {
		f.db.exec("DELETE FROM entries");
		const insert = f.db.prepare("INSERT INTO entries VALUES (?, ?)");
		for (const g of ["a", "b"]) for (const i of ["a", "b"]) insert.run(g, i);
		const slot: ShapeSlot = { last: undefined };
		const shared = ["a", "b"];
		const make = (first: readonly string[], second: readonly string[], shape: "rows" | "count") => {
			const condition: WhereNode = { and: [{ inArray: ["item", second] }, { inArray: ["group", first] }] };
			return new ReadPlan(new Query(entries, condition, [], undefined), "entries", {}, shape, new Map(), slot);
		};
		const count = make(shared, shared, "count").count();
		expect(f.db.prepare(count.sql).get(...count.params)?.count).toBe(4);
		const first = make(shared, shared, "rows").select({ after: ["a", "a"], limit: 10 });
		expect(f.read(first).map((row) => [row.group, row.item])).toEqual([
			["a", "b"],
			["b", "a"],
			["b", "b"],
		]);
		const second = make(shared, ["b"], "rows").select({ after: ["a", "a"], limit: 10 });
		expect(f.read(second).map((row) => [row.group, row.item])).toEqual([
			["a", "b"],
			["b", "b"],
		]);
		const third = make(["b"], shared, "rows").select({ after: ["a", "a"], limit: 10 });
		expect(f.read(third).map((row) => [row.group, row.item])).toEqual([
			["b", "a"],
			["b", "b"],
		]);
	} finally {
		f.db.close();
	}
});

it("keeps membership filters inside exists when the outer list is split into seeks", () => {
	const f = fixture();
	try {
		const owners = defineColumns("owners", { columns: { group: str(), active: bool() }, key: ["group"] });
		const definition = defineTable("owners", { version: 1, columns: owners.columns, key: ["group"], exposes: owners });
		f.db.exec('CREATE TABLE owners ("group" TEXT PRIMARY KEY, active INTEGER) STRICT, WITHOUT ROWID');
		f.db.exec("INSERT INTO owners VALUES ('large', 1), ('small000', 0), ('small001', 1)");
		const q = query(entries).where((row) =>
			and(
				inArray(row.group, ["large", "small000", "small001"]),
				exists(owners, { group: row.group }, (owner) => inArray(owner.active, [true])),
			),
		);
		const plan = new ReadPlan(q, "entries", {}, "rows", new Map([[owners.name, { table: "owners", definition }]]));
		const statement = plan.select({ after: ["large", "02998"], limit: 100 });
		expect(f.read(statement).map((row) => [row.group, row.item])).toEqual([
			["large", "02999"],
			["small001", "a"],
			["small001", "b"],
			["small001", "c"],
		]);
		expect(f.db.prepare(plan.count().sql).get(...plan.count().params)?.count).toBe(3_003);
	} finally {
		f.db.close();
	}
});

it("keeps all positions in wide ordered cursors", () => {
	const names = Array.from({ length: 32 }, (_, at) => `c${at}`);
	const wide = defineTable("wide", {
		version: 1,
		columns: Object.fromEntries(names.map((name) => [name, int()])),
		key: ["c31"],
	});
	let q = query(wide).where((row) => and(eq(row.c0!, 0), inArray(row.c1!, [0, 1])));
	for (const name of names) q = q.orderBy((row) => row[name]!);
	const db = new DatabaseSync(":memory:");
	try {
		db.exec(
			`CREATE TABLE wide (${names.map((name) => `${name} INTEGER`).join(", ")}, PRIMARY KEY (c31)) STRICT, WITHOUT ROWID`,
		);
		const insert = db.prepare(`INSERT INTO wide VALUES (${names.map(() => "?").join(", ")})`);
		for (const last of [0, 1, 2]) insert.run(...names.map((_, at) => (at === 31 ? last : 0)));
		const plan = new ReadPlan(q, "wide", {}, "rows", new Map());
		const after = names.map(() => 0),
			through = names.map((_, at) => (at === 31 ? 1 : 0));
		const statement = plan.select({ after, through, limit: 10 });
		expect(
			db
				.prepare(statement.sql)
				.all(...statement.params)
				.map((row) => row.c31),
		).toEqual([1]);
	} finally {
		db.close();
	}
});
