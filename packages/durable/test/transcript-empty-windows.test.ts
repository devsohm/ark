import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { ConversationTranscript, ROOT_CONVERSATION_ID, type ConversationView } from "../src/index.ts";
import { idFromNumber } from "../src/identifiers.ts";
import type { EntryId } from "../src/types.ts";

const id = (value: number) => idFromNumber<EntryId>(value);
const view = (entries: readonly number[], before?: number): ConversationView => ({
	conversation: { id: ROOT_CONVERSATION_ID },
	docs: {},
	entries: entries.map((value) => ({ id: id(value), conversationId: ROOT_CONVERSATION_ID, kind: "message" })),
	...(before === undefined ? {} : { before: id(before) }),
});

test("a newer empty window retains previous entries and a fillable history gap", async () => {
	const queries: unknown[] = [];
	const transcript = new ConversationTranscript(async (query) => {
		queries.push(query);
		return { items: view([15]).entries };
	});
	transcript.merge(view([10]));
	const newer = view([], 20),
		disconnected = transcript.merge(newer);
	expect(disconnected.items).toEqual([
		{ kind: "entry", entry: view([10]).entries[0] },
		{ kind: "gap", after: 10, upTo: 21 },
	]);
	expect(transcript.merge(newer)).toEqual(disconnected);
	const gap = disconnected.items.find((item) => item.kind === "gap");
	if (!gap || gap.kind !== "gap") throw new Error("Missing history gap");
	expect((await transcript.fillGap(gap, context)).items).toEqual(
		[10, 15].map((value) => ({ kind: "entry", entry: view([value]).entries[0] })),
	);
	expect(queries).toEqual([{ minEntryId: 11, maxEntryId: 20, order: "ascending" }]);
});

test("older empty windows preserve the newest boundary without inventing entries", () => {
	const transcript = new ConversationTranscript(async () => ({ items: [] }));
	transcript.merge(view([], 50));
	expect(transcript.merge(view([], 10)).items).toEqual([{ kind: "earlier" }, { kind: "gap", after: 10, upTo: 51 }]);
	expect(transcript.newest).toBe(50);
	expect(transcript.resume).toEqual({ from: 51 });
});
