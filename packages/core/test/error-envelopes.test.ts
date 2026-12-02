import { expect, it } from "vitest";
import { objectsErrorFromJson } from "../src/data/internal.ts";

it("rejects malformed error envelopes before constructing a remote error", () => {
	for (const value of [
		null,
		"failure",
		[],
		{ code: "gone", message: "Stopped", cause: "private" },
		{ code: "gone", message: 17 },
	])
		expect(() => objectsErrorFromJson(value)).toThrow("Invalid ObjectsError JSON");
	expect(objectsErrorFromJson({ code: "gone", message: "Stopped" })).toMatchObject({
		code: "gone",
		message: "Stopped",
	});
});
