import { track, type JsonValue } from "@ark/core/json-changes";
import { describe, expect, it } from "vitest";
import { assignJson } from "../src/agents/json-updates.ts";

describe("JSON assignment", () => {
	it("preserves a prototype-named argument as data during repeated updates", () => {
		const tracker = track<{ message: JsonValue }>({ message: { arguments: { path: "a" } } });
		const change = tracker.beginChange();
		assignJson(change.state, "message", JSON.parse('{"arguments":{"path":"ab","__proto__":{"marked":true}}}'));
		tracker.adopt(change.prepare());
		expect(Object.getOwnPropertyDescriptor(Object.prototype, "marked")).toBeUndefined();
		expect(JSON.stringify(tracker.value)).toBe('{"message":{"arguments":{"path":"ab","__proto__":{"marked":true}}}}');
	});
	it("uses field plans to append strings and preserve completed values", () => {
		const tracker = track({ text: "first", finished: { answer: 42 } });
		const change = tracker.beginChange();
		assignJson(change.state, "text", "first second", { kind: "append", text: " second" });
		assignJson(change.state, "finished", { answer: 0 }, { kind: "keep" });
		tracker.adopt(change.prepare());
		expect(tracker.value).toEqual({ text: "first second", finished: { answer: 42 } });
	});

	it("removes obsolete object fields and replaces a shrinking array without changing the earlier revision", () => {
		const tracker = track<{ object: { kept: number; removed?: boolean }; rows: number[]; text: string }>({
			object: { kept: 1, removed: true },
			rows: [1, 2, 3],
			text: "before",
		});
		const earlier = tracker.value;
		const change = tracker.beginChange();
		assignJson(change.state, "object", { kept: 2, removed: false });
		assignJson(change.state, "object", { kept: 3 });
		assignJson(change.state, "rows", [4]);
		assignJson(change.state, "text", "replacement", { kind: "append", text: "!" });
		tracker.adopt(change.prepare());
		expect(tracker.value).toEqual({ object: { kept: 3 }, rows: [4], text: "replacement" });
		expect(earlier).toEqual({ object: { kept: 1, removed: true }, rows: [1, 2, 3], text: "before" });
	});
});
