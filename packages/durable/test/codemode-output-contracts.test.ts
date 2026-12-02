import type { CodemodeError, CodemodeResult } from "@ark/codemode/portable";
import { expect, test, vi } from "vitest";
import { formatResult, type OutputFile } from "../src/codemode/output.ts";

const options = () => ({
	generatedImages: 0,
	wallMs: 1500,
	maxOutputTokens: 1000,
	calls: [] as { name: string; status: string }[],
	limits: { maxBytes: 100_000, maxLines: 1000 },
	write: vi.fn<OutputFile>(async (name) => ({ kind: "saved", path: `/saved/${name}` })),
});
const text = (content: Awaited<ReturnType<typeof formatResult>>["content"]) =>
	content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");

test.each<{ error: CodemodeError; expected: string }>([
	{ error: { kind: "script", message: "broken" }, expected: "Error: broken" },
	{ error: { kind: "script", name: "RangeError", message: "too large" }, expected: "RangeError: too large" },
	{ error: { kind: "script", message: "broken", stack: "script.js:3" }, expected: "script.js:3" },
	{ error: { kind: "timeout", message: "deadline" }, expected: "Script timed out: deadline" },
	{ error: { kind: "aborted", message: "cancelled" }, expected: "Script aborted: cancelled" },
	{ error: { kind: "sandbox", message: "worker stopped" }, expected: "Script sandbox failed: worker stopped" },
])("script output renders $expected and preserves completed effects", async ({ error, expected }) => {
	const configuration = options();
	configuration.calls = [{ name: "write", status: "ok" }];
	const result = await formatResult({ ok: false, error, output: [], calls: [] }, configuration);
	expect(text(result.content)).toBe(
		`Script failed\nWall time 1.5 seconds\nOutput:\n\nScript error:\n${expected}\n\nTool calls made before the failure (they are not undone): write (ok)`,
	);
	expect(configuration.write).not.toHaveBeenCalled();
});

test.each([1, 2])("script output reports %i generated images when none were displayed", async (generatedImages) => {
	const result = await formatResult(
		{ ok: true, value: undefined, output: [], calls: [], storeWrites: { set: {}, delete: [] } },
		{
			...options(),
			generatedImages,
		},
	);
	expect(text(result.content)).toContain(
		`returned ${generatedImages} image${generatedImages === 1 ? "" : "s"} that the script did not show`,
	);
	expect(result.content.some((item) => item.type === "image")).toBe(false);
});

test("unrecognized image types get a binary filename while their content remains available", async () => {
	const configuration = options();
	const image = { type: "image" as const, mimeType: "image/avif", data: "AQID" };
	const result = await formatResult(
		{ ok: true, value: undefined, output: [image], calls: [], storeWrites: { set: {}, delete: [] } },
		configuration,
	);
	expect(configuration.write).toHaveBeenCalledExactlyOnceWith("image-1.bin", new Uint8Array([1, 2, 3]));
	expect(result.content).toContainEqual(image);
	expect(text(result.content)).toContain("[Image saved to /saved/image-1.bin (image/avif, 3 bytes)]");
});

test("a byte budget smaller than one text character still saves the full output", async () => {
	const configuration = options();
	configuration.limits.maxBytes = 1;
	const result: CodemodeResult = {
		ok: true,
		value: "complete output",
		output: [],
		calls: [],
		storeWrites: { set: {}, delete: [] },
	};
	const formatted = await formatResult(result, configuration);
	expect(configuration.write).toHaveBeenCalledExactlyOnceWith("output.txt", "complete output");
	expect(formatted.fullOutputPath).toBe("/saved/output.txt");
	expect(text(formatted.content)).toContain("[Full output: /saved/output.txt (read with offset/limit)]");
	expect(text(formatted.content)).not.toContain("complete output");
});
