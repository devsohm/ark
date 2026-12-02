import { describe, expect, it } from "vitest";
import { PendingOps, type Op } from "../src/json-changes/index.ts";

describe("pending changes", () => {
	it("folds independent leaves without rewriting the received batches", () => {
		const queue = new PendingOps();
		const received: readonly Op[] = [["a", ["answer"], "A"]];
		queue.push(received);
		const first = queue.take();
		expect(first.kind === "ops" && first.ops).toBe(received);
		queue.push(received);
		queue.push([
			["s", ["tokens"], 1],
			["a", ["answer"], "B"],
		]);
		queue.push([["s", ["tokens"], 2]]);
		expect(queue.take()).toEqual({
			kind: "ops",
			ops: [
				["a", ["answer"], "AB"],
				["s", ["tokens"], 2],
			],
		});
		expect(received).toEqual([["a", ["answer"], "A"]]);
	});
	it("keeps edits on either side of a structural change in order", () => {
		const queue = new PendingOps();
		queue.push([["s", ["rows", 0], "old"]]);
		queue.push([["p", ["rows"], 0, 1, ["new"]]]);
		queue.push([["s", ["rows", 0], "last"]]);
		expect(queue.take()).toEqual({
			kind: "ops",
			ops: [
				["s", ["rows", 0], "old"],
				["p", ["rows"], 0, 1, ["new"]],
				["s", ["rows", 0], "last"],
			],
		});
		expect(queue.size).toBe(0);
	});
	it.each(["take", "replacement"] as const)("recovers an overflowed reader through %s", (recovery) => {
		const queue = new PendingOps();
		expect(queue.take()).toEqual({ kind: "ops", ops: [] });
		queue.push([]);
		const received: Op[] = Array.from({ length: 10_001 }, (_, index) => ["p", ["rows"], index, 0, [index]]);
		queue.push(received);
		expect(queue.size).toBe(received.length);
		queue.push([["s", ["ready"], true]]);
		expect(queue.size).toBe(1);
		queue.push([["s", ["ignored"], true]]);
		if (recovery === "take") {
			expect(queue.take()).toEqual({ kind: "replace" });
			expect(queue.take()).toEqual({ kind: "ops", ops: [] });
		} else {
			const replacement: Op[] = [["r", { rows: [], ready: true }]];
			queue.push(replacement);
			expect(queue.take()).toEqual({ kind: "ops", ops: replacement });
		}
		queue.push([["a", ["output"], "next"]]);
		expect(queue.take()).toEqual({ kind: "ops", ops: [["a", ["output"], "next"]] });
		expect(received).toHaveLength(10_001);
		expect(received.at(-1)).toEqual(["p", ["rows"], 10_000, 0, [10_000]]);
	});

	it("folds string sets and appends without crossing an array edit", () => {
		const queue = new PendingOps();
		queue.push([["s", ["output"], "first"]]);
		queue.push([["a", ["output"], "-second"]]);
		queue.push([["s", ["output"], "replaced"]]);
		queue.push([["a", ["output"], "-last"]]);
		queue.push([["p", ["rows"], 0, 0, [1]]]);
		queue.push([["s", ["output"], "after"]]);
		expect(queue.take()).toEqual({
			kind: "ops",
			ops: [
				["s", ["output"], "replaced-last"],
				["p", ["rows"], 0, 0, [1]],
				["s", ["output"], "after"],
			],
		});
	});
});
