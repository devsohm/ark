import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const { track } = await import(pathToFileURL(process.argv[2]));
const depth = 6000;
const tree = { count: 0 };
let leaf = tree;
for (let index = 0; index < depth; index++) {
	leaf.next = { count: 0 };
	leaf = leaf.next;
}
const initial = { counter: 0, tree, rows: Array.from({ length: 256 }, () => ({ count: 0 })) };
const tracker = track(initial);
const change = tracker.beginChange();
for (const row of change.state.rows) row.count = 1;
let draft = change.state.tree;
for (let index = 0; index < depth; index++) draft = draft.next;
draft.count = 1;

assert.throws(() => change.prepare(), RangeError);
assert.throws(() => change.state, TypeError);
assert.equal(tracker.value, initial);
assert.equal(tracker.revision, 0);
assert.equal(leaf.count, 0);
assert(initial.rows.every((row) => row.count === 0));

const retry = tracker.beginChange();
retry.state.counter = 1;
tracker.adopt(retry.prepare());
assert.equal(tracker.value.counter, 1);
assert.equal(tracker.revision, 1);
assert.equal(tracker.value.tree, initial.tree);
assert.equal(tracker.value.rows, initial.rows);
assert.equal(leaf.count, 0);
process.stdout.write("delta-stack-cleanup: passed\n");
