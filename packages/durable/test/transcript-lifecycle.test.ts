import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import {
	ConversationTranscript,
	createRegistry,
	Runtime,
	MemoryStorage,
	type ConversationView,
	type EntryLoader,
	type EntryRecord,
} from "../src/index.ts";

async function fixture() {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	const conversation = await runtime.root(context);
	const entries = await conversation.commit(async (tx) => {
		const entries: EntryRecord[] = [];
		for (let index = 0; index < 12; index++)
			entries.push(await tx.appendEntry(conversation.id, { kind: `row-${index}` }));
		return entries;
	}, context);
	const view = (start: number, end: number): ConversationView => ({
		conversation: { id: conversation.id },
		entries: entries.slice(start, end),
		...(start > 0 ? { before: entries[start - 1]!.id } : {}),
		docs: {},
	});
	const load: EntryLoader = (query, limit, ctx) => conversation.entries(query, limit, undefined, ctx);
	return { runtime, entries, view, load };
}

test("transcript acquisition validates its page size and distinguishes an empty history from an unmerged one", async () => {
	const { runtime, view, load } = await fixture();
	try {
		for (const pageSize of [0, -1, 0.5, NaN, Infinity])
			expect(() => new ConversationTranscript(load, { pageSize })).toThrow(RangeError);
		const transcript = new ConversationTranscript(load);
		expect(transcript.newest).toBeUndefined();
		expect(transcript.resume).toBeUndefined();
		await expect(transcript.loadEarlier(context)).rejects.toThrow("merge a view first");
		const gap = { kind: "gap", after: view(0, 1).entries[0]!.id, upTo: view(1, 2).entries[0]!.id } as const;
		await expect(transcript.fillGap(gap, context)).rejects.toThrow("merge a view first");
		const empty = transcript.merge(view(0, 0));
		expect(transcript.resume).toEqual({});
		expect(await transcript.loadEarlier(context)).toBe(empty);
		const populated = transcript.merge(view(0, 3));
		expect(transcript.merge({ ...view(0, 3), docs: populated.docs, conversation: populated.conversation })).toBe(
			populated,
		);
		expect(await transcript.fillGap(gap, context)).toBe(populated);
	} finally {
		await runtime.close(context);
	}
});

test("concurrent page requests share failures and retry against the remaining gap", async () => {
	const { runtime, entries, view, load } = await fixture();
	try {
		let unavailable = true;
		let reads = 0;
		const transcript = new ConversationTranscript(
			(query, limit, ctx) => {
				reads++;
				if (unavailable) throw new Error("Disconnected");
				return load(query, limit, ctx);
			},
			{ pageSize: 2 },
		);
		transcript.merge(view(4, 6));
		const current = transcript.merge(view(10, 12));
		const gap = current.items.find((item) => item.kind === "gap");
		if (!gap || gap.kind !== "gap") throw new Error("Missing gap");
		const earlier = transcript.loadEarlier(context);
		expect(transcript.loadEarlier(context)).toBe(earlier);
		const filling = transcript.fillGap(gap, context);
		expect(transcript.fillGap(gap, context)).toBe(filling);
		const rejected = await Promise.allSettled([earlier, filling]);
		expect(rejected).toEqual([0, 1].map(() => ({ status: "rejected", reason: new Error("Disconnected") })));
		expect(reads).toBe(2);
		unavailable = false;
		await transcript.loadEarlier(context);
		const firstPage = await transcript.fillGap(gap, context);
		const remaining = firstPage.items.find((item) => item.kind === "gap");
		if (!remaining || remaining.kind !== "gap") throw new Error("Missing remaining gap");
		expect(remaining.after).toBe(entries[7]!.id);
		const retry = transcript.fillGap(gap, context);
		expect(transcript.fillGap(remaining, context)).toBe(retry);
		const joined = await retry;
		expect(joined.items.some((item) => item.kind === "gap")).toBe(false);
		const complete = await transcript.loadEarlier(context);
		expect(complete.items.flatMap((item) => (item.kind === "entry" ? [item.entry.kind] : []))).toEqual(
			entries.map((entry) => entry.kind),
		);
		expect(reads).toBe(6);
	} finally {
		await runtime.close(context);
	}
});

test("out-of-order windows preserve gaps until their full intervals are known", async () => {
	const { runtime, entries, view, load } = await fixture();
	try {
		const transcript = new ConversationTranscript(load, { pageSize: 1 });
		transcript.merge(view(9, 12));
		const separated = transcript.merge(view(2, 4));
		expect(separated.items.filter((item) => item.kind === "gap")).toHaveLength(1);
		const split = transcript.merge(view(6, 7));
		expect(split.items.filter((item) => item.kind === "gap")).toHaveLength(2);
		const filled = transcript.merge(view(3, 10));
		expect(filled.items.some((item) => item.kind === "gap")).toBe(false);
		expect(filled.items.flatMap((item) => (item.kind === "entry" ? [item.entry.id] : []))).toEqual(
			entries.slice(2).map((entry) => entry.id),
		);
		const reset = transcript.merge(view(0, 12));
		expect(reset.items).toHaveLength(12);
		expect(await transcript.loadEarlier(context)).toBe(reset);
	} finally {
		await runtime.close(context);
	}
});
