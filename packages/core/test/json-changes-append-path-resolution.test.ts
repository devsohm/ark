import { expect, test } from "vitest";
import {
	applyImmutable,
	assertValidOp,
	PathError,
	PendingOps,
	UnsafePathError,
	type Op,
} from "../src/json-changes/index.ts";

test.each([
	{ path: ["rows", "0"], error: UnsafePathError },
	{ path: ["rows", "length"], error: UnsafePathError },
	{ path: ["missing"], error: PathError },
])("an append to $path rejects the unresolved target without changing its input", ({ path, error }) => {
	const initial = { rows: ["retained"], stable: { text: "unchanged" } };
	const previous = structuredClone(initial);
	const operation: Op = ["p", path, 0, 0, ["appended"]];
	expect(() => assertValidOp(operation)).not.toThrow();
	expect(() => applyImmutable(initial, [operation])).toThrow(error);
	expect(initial).toEqual(previous);
	expect(applyImmutable(initial, [["p", ["rows"], 1, 0, ["valid append"]]])).toEqual({
		rows: ["retained", "valid append"],
		stable: { text: "unchanged" },
	});
});

test.each([false, true])("folding preserves an invalid string append across separate updates=%s", (separate) => {
	const pending = new PendingOps();
	const operations: Op[] = [
		["s", ["text"], 17],
		["a", ["text"], "tail"],
	];
	if (separate) {
		pending.push([["s", ["text"], 17]]);
		pending.push([["a", ["text"], "tail"]]);
	} else pending.push(operations);
	const taken = pending.take();
	expect(taken.kind).toBe("ops");
	if (taken.kind !== "ops") throw new Error("Two operations must fit in the pending buffer");
	expect(taken.ops).toEqual(operations);
	const initial = { text: "before" };
	expect(() => applyImmutable(initial, taken.ops)).toThrow();
	expect(initial).toEqual({ text: "before" });
	pending.push([["s", ["text"], "recovered"]]);
	const next = pending.take();
	if (next.kind !== "ops") throw new Error("The next update must fit in the pending buffer");
	expect(applyImmutable(initial, next.ops)).toEqual({ text: "recovered" });
	expect(pending.take()).toEqual({ kind: "ops", ops: [] });
});
