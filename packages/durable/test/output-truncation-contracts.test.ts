import { expect, test } from "vitest";
import { formatSize, truncateHead, truncateHeadOf } from "../src/truncate.ts";

test("empty and newline-terminated output retain accurate line and byte counts", () => {
	expect(truncateHead("")).toMatchObject({
		content: "",
		truncated: false,
		totalLines: 0,
		totalBytes: 0,
		outputLines: 0,
		outputBytes: 0,
	});
	expect(truncateHead("alpha\nbeta\n")).toMatchObject({
		content: "alpha\nbeta\n",
		truncated: false,
		totalLines: 2,
		totalBytes: 11,
		outputLines: 2,
		outputBytes: 11,
	});
	expect(formatSize(12)).toBe("12B");
	expect(formatSize(1536)).toBe("1.5KB");
	expect(formatSize(1572864)).toBe("1.5MB");
});

test("head truncation retains complete UTF-8 lines and reports which limit stopped output", () => {
	expect(truncateHead("😀\nsecond\nthird", { maxBytes: 7 })).toMatchObject({
		content: "😀",
		truncated: true,
		truncatedBy: "bytes",
		outputLines: 1,
		outputBytes: 4,
		firstLineExceedsLimit: false,
		lastLinePartial: false,
	});
	expect(truncateHead("😀\nsecond", { maxBytes: 3 })).toMatchObject({
		content: "",
		truncated: true,
		truncatedBy: "bytes",
		outputLines: 0,
		firstLineExceedsLimit: true,
	});
	expect(truncateHead("a\nb\nc", { maxLines: 2 })).toMatchObject({
		content: "a\nb",
		truncated: true,
		truncatedBy: "lines",
		outputLines: 2,
	});
	expect(truncateHeadOf("a\n", { lines: 1, bytes: 2 }, { maxBytes: 1 })).toMatchObject({
		content: "a",
		truncated: true,
		truncatedBy: "bytes",
		outputBytes: 1,
	});
});
