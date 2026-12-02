import { expect, test, vi } from "vitest";
import { formatResult, type OutputFile } from "../src/codemode/output.ts";

test.each([
	{ value: "", expected: "" },
	{ value: Symbol("completed"), expected: "Symbol(completed)" },
	{ value: { toJSON: () => undefined, toString: (): string => "completed" }, expected: "completed" },
])("script return value $expected remains inspectable without a spill file", async ({ value, expected }) => {
	const write = vi.fn<OutputFile>(async (name) => ({ kind: "saved", path: `/output/${name}` }));
	const result = await formatResult(
		{ ok: true, value, output: [], calls: [], storeWrites: { set: {}, delete: [] } },
		{
			generatedImages: 0,
			wallMs: 0,
			maxOutputTokens: 1000,
			calls: [],
			limits: { maxBytes: 100_000, maxLines: 1000 },
			write,
		},
	);
	expect(result).toEqual({
		content: [
			{ type: "text", text: "Script completed\nWall time 0.0 seconds\nOutput:\n" },
			{ type: "text", text: expected },
		],
	});
	expect(write).not.toHaveBeenCalled();
});
