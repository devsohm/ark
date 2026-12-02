import { expect, test } from "vitest";
import { applyImmutable, diffRevisions } from "../src/json-changes/index.ts";
import type { JsonValue } from "../src/json.ts";

const fixtures: { name: string; revisions: () => [JsonValue, JsonValue] }[] = [
	{
		name: "a final semantic array anchor with more field edits than the operation budget",
		revisions: () => {
			const shared = { saved: true };
			return [
				[{ ...Object.fromEntries(Array.from({ length: 4097 }, (_, i) => [`field${i}`, 0])), shared }],
				[{ ...Object.fromEntries(Array.from({ length: 4097 }, (_, i) => [`field${i}`, 1])), shared }],
			];
		},
	},
	{
		name: "a text edit after a full batch of field changes",
		revisions: () => [
			{ ...Object.fromEntries(Array.from({ length: 4096 }, (_, i) => [`field${i}`, 0])), text: "before" },
			{ ...Object.fromEntries(Array.from({ length: 4096 }, (_, i) => [`field${i}`, 1])), text: "forever" },
		],
	},
	{
		name: "interleaved array edits and unchanged anchors",
		revisions: () => [
			Array.from({ length: 10000 }, (_, i) => (i % 2 ? i : { value: 0 })),
			Array.from({ length: 10000 }, (_, i) => (i % 2 ? i : { value: 1 })),
		],
	},
	{
		name: "deleting more fields than a single operation batch can retain",
		revisions: () => [Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`field${i}`, i])), {}],
	},
];

test.each(fixtures)("revision diff safely replaces $name", ({ revisions }) => {
	const [before, after] = revisions();
	const original = structuredClone(before);
	const operations = diffRevisions(before, after);
	expect(operations).toEqual([["r", after]]);
	expect(applyImmutable(before, operations)).toEqual(after);
	expect(before).toEqual(original);
});
