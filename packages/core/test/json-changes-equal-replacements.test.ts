import { expect, test } from "vitest";
import { applyImmutable, track } from "../src/json-changes/index.ts";

test.each([{ value: 3 }, { text: "hello", nested: { rows: [1, 2] } }, [3, 1, 3], []])(
	"an equal replacement retains the committed value and still invalidates an older draft: %j",
	(initial) => {
		const tracker = track(initial),
			draft = tracker.beginChange(),
			replacement = tracker.prepareReplace(structuredClone(initial));
		expect(replacement.base).toBe(initial);
		expect(replacement.value).toBe(initial);
		expect(replacement.ops).toEqual([]);
		expect(applyImmutable(initial, replacement.ops)).toBe(initial);
		tracker.adopt(replacement);
		expect(tracker.value).toBe(initial);
		expect(tracker.revision).toBe(1);
		expect(() => draft.prepare()).toThrow(/settled|stale/);
		expect(() => tracker.adopt(replacement)).toThrow(/already/);
		draft.abort();
	},
);
