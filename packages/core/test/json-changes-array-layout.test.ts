import { expect, test } from "vitest";
import { ArrayLayout, type Span, type StoredRef } from "../src/json-changes/array-layout.ts";

function values(layout: ArrayLayout, base: StoredRef[]): StoredRef[] {
	return Array.from({ length: layout.length }, (_, index) => {
		const span = layout.locate(index);
		const at = span.start + span.step * layout.offset;
		return span.kind === "base" ? base[at] : span.source.refs[at];
	});
}

function replay(layout: ArrayLayout, base: StoredRef[]): StoredRef[] {
	let result = [...base];
	const plan = layout.plan;
	for (let index = 0; index < plan.removals.length; index += 2)
		result.splice(plan.removals[index], plan.removals[index + 1]);
	if (plan.permutation) result = plan.permutation.map((index) => result[index]);
	for (let index = 0; index < plan.insertions.length; index += 3) {
		const [at, first, end] = plan.insertions.slice(index, index + 3);
		const inserted = layout.spans.slice(first, end).flatMap((span) => {
			if (span.kind !== "insert") throw new Error("Insertion plan contains a base span");
			return Array.from({ length: span.length }, (_, offset) => span.source.refs[span.start + offset * span.step]);
		});
		result.splice(at, 0, ...inserted);
	}
	return result;
}

test.each([1, -1] as const)("single-element spans retain their %i ordering when joined", (step) => {
	const base = [10, 20, 30, 40],
		layout = new ArrayLayout(base.length);
	const spans: Span[] =
		step === 1
			? [
					{ kind: "base", start: 1, length: 1, step },
					{ kind: "base", start: 2, length: 1, step },
				]
			: [
					{ kind: "base", start: 2, length: 1, step: 1 },
					{ kind: "base", start: 1, length: 1, step: 1 },
				];
	layout.replace(0, base.length, spans);
	const expected = step === 1 ? [20, 30] : [30, 20];
	expect(values(layout, base)).toEqual(expected);
	expect(replay(layout, base)).toEqual(expected);
	for (const index of [-1, layout.length, layout.length + 3]) expect(() => layout.locate(index)).toThrow(RangeError);
	const before = values(layout, base);
	layout.replace(0, 0, []);
	expect(values(layout, base)).toEqual(before);
});

test.each([1, 17, 1001])("array layout plans replay mixed native edits, seed %i", (seed) => {
	const base = Array.from({ length: 32 }, (_, index) => index);
	const layout = new ArrayLayout(base.length),
		expected: StoredRef[] = [...base];
	let random = seed;
	const next = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0);
	for (let count = 0; count < 120; count++) {
		const index = next() % (expected.length + 1),
			remove = next() % 4;
		if (count % 7 === 0) {
			layout.reverse();
			expected.reverse();
		} else if (count % 11 === 0) {
			const length = next() % 40;
			layout.length = length;
			if (length > expected.length) expected.push(...Array.from({ length: length - expected.length }, () => null));
			else expected.length = length;
		} else {
			const inserted = Array.from({ length: next() % 4 }, () => next() % 1000);
			layout.insert(index, remove, inserted);
			expected.splice(index, remove, ...inserted);
		}
		expect(values(layout, base)).toEqual(expected);
		expect(replay(layout, base)).toEqual(expected);
	}
});
