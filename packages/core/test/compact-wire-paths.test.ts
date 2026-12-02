import { expect, test } from "vitest";
import { decoder, PathError } from "../src/json-changes/index.ts";

test.each([["s", 1], ["d"], ["a", "text"], ["t", 1], ["p", 0, 0, []], ["m", [0]]])(
	"a compact %s operation needs a previous path and leaves the decoder usable after rejection",
	(...wire) => {
		const read = decoder();
		expect(() => read.decode([wire])).toThrow(PathError);
		expect(read.decode([["s", ["value"], 7]])).toEqual([["s", ["value"], 7]]);
	},
);
