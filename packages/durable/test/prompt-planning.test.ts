import { fauxAssistantMessage, type SystemMessage, type Tool } from "@ark/ai";
import { getCurrentTools } from "@ark/ai/utils/transcript";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { Type } from "typebox";
import { expect, test } from "vitest";
import { planSystemEntries, renderSections, replaySections } from "../src/agents/prompt-builder.ts";
import type { ContextView, PromptInput, PromptSection, ToolRegistration } from "../src/runtime-types.ts";
import { ROOT_CONVERSATION_ID, type EntryId, type EntryRecord } from "../src/types.ts";
import { idFromNumber } from "../src/identifiers.ts";
import { SystemEntry } from "../src/conversations/entries.ts";
import { section } from "../src/extensions/definitions.ts";

const system = (sections: Record<string, string | null>): SystemMessage => ({
	role: "system",
	content: "",
	sections,
	timestamp: 1,
});
const tool = (name: string, description = name): Tool => ({ name, description, parameters: Type.Object({}) });

test("prompt patches preserve ordered sections and tool declarations across removals and replacements", () => {
	let messages: ContextView["messages"] = [];
	const steps = [
		{ sections: { location: "workspace", mode: "edit" }, tools: [tool("read"), tool("write")] },
		{ sections: { mode: "plan", location: "workspace" }, tools: [tool("write", "restricted"), tool("read")] },
		{ sections: { location: "workspace" }, tools: [tool("read")] },
		{ sections: {}, tools: [] },
	];
	for (const step of steps) {
		const desired = new Map(Object.entries(step.sections));
		const view: ContextView = { head: undefined, entries: [], contributions: [], messages };
		const planned = planSystemEntries(view, desired, step.tools, 10);
		messages = [...messages, ...planned.flatMap((entry) => entry.model ?? [])];
		expect([...replaySections(messages)]).toEqual([...desired]);
		expect(getCurrentTools(messages)).toEqual(step.tools);
		expect(planSystemEntries({ ...view, messages }, desired, step.tools, 11)).toEqual([]);
	}
	expect(
		replaySections([system({ one: "1", two: "2" }), fauxAssistantMessage("answer"), system({ one: null })]),
	).toEqual(new Map([["two", "2"]]));
});

test("section rendering keeps the last shown value after an error and propagates cancellation", async () => {
	const failure = new Error("Section failed");
	const sections: PromptSection<ToolRegistration>[] = [
		section("plain", () => "Instructions", { tag: false }),
		{ key: "tagged", render: () => "Details" },
		{ key: "omitted", render: () => undefined },
		{
			key: "recoverable",
			render: () => {
				throw failure;
			},
		},
		{
			key: "new",
			render: () => {
				throw failure;
			},
		},
	];
	const input: PromptInput = {
		conversationId: ROOT_CONVERSATION_ID,
		agent: { thinkingLevel: "off", tools: [], callable: [], deferred: [], extensions: [], sections: [] },
		env: undefined,
		shown: {},
		read: { snapshot: async () => undefined, snapshotAsOf: async () => undefined },
	};
	const failures: unknown[] = [];
	expect(
		await renderSections(
			sections,
			input,
			new Map([["recoverable", "Last value"]]),
			(error) => failures.push(error),
			context,
		),
	).toEqual(
		new Map([
			["plain", "Instructions"],
			["tagged", "<tagged>\nDetails\n</tagged>"],
			["recoverable", "Last value"],
		]),
	);
	expect(failures).toEqual([failure, failure]);
	await expect(
		renderSections(
			sections,
			input,
			new Map(),
			() => {
				throw new Error("Unexpected report");
			},
			{ ...context, abortSignal: AbortSignal.abort() },
		),
	).rejects.toBe(failure);
});

test("a context head replaces earlier system entries with one complete baseline and removes obsolete tools", () => {
	const original: EntryRecord = {
		id: idFromNumber<EntryId>(1),
		conversationId: ROOT_CONVERSATION_ID,
		kind: SystemEntry.kind,
		model: [{ ...system({ old: "Old instructions" }), toolsAdded: [tool("old")] }],
	};
	const head: EntryRecord = {
		id: idFromNumber<EntryId>(2),
		conversationId: ROOT_CONVERSATION_ID,
		kind: "context-head",
	};
	const view: ContextView = {
		head,
		entries: [original, head],
		contributions: [],
		messages: [...(original.model ?? [])],
	};
	const planned = planSystemEntries(view, new Map([["current", "Current instructions"]]), [tool("read")], 30);
	expect(planned).toEqual([
		{
			model: [
				{
					role: "system",
					content: "",
					sections: { current: "Current instructions" },
					toolsAdded: [tool("read")],
					timestamp: 30,
				},
			],
			edits: [{ target: original.id, action: "omit" }],
		},
	]);
	const baseline = planned.flatMap((entry) => entry.model ?? []);
	expect([...replaySections(baseline)]).toEqual([["current", "Current instructions"]]);
	expect(getCurrentTools(baseline)).toEqual([tool("read")]);
	const later: EntryRecord = {
		id: idFromNumber<EntryId>(3),
		conversationId: ROOT_CONVERSATION_ID,
		kind: SystemEntry.kind,
		model: baseline,
	};
	expect(
		planSystemEntries(
			{ ...view, entries: [...view.entries, later], messages: baseline },
			new Map([["current", "Current instructions"]]),
			[tool("read")],
			31,
		),
	).toEqual([]);
});
