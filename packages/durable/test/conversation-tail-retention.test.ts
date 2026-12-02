import { expect, test, vi } from "vitest";
import { idFromNumber } from "../src/identifiers.ts";
import type { ConversationId, EntryId } from "../src/index.ts";
import { ConversationTails, type HeadMarker } from "../src/session/conversation-tails.ts";

function marker(number: number): HeadMarker {
	return {
		id: idFromNumber<EntryId>(number + 10000),
		conversationId: idFromNumber<ConversationId>(number),
		kind: "head",
		head: idFromNumber<EntryId>(number + 10000),
	};
}

test("head retention is bounded independently from the more recent entry-tail cache", async () => {
	const tails = new ConversationTails();
	for (let index = 1; index <= 257; index++) tails.apply([{ type: "entry", value: marker(index) }]);
	expect(tails.size).toBe(257);
	expect(tails.markers).toBe(256);
	const first = marker(1),
		second = marker(2);
	const readFirst = vi.fn(async () => first),
		readSecond = vi.fn(async () => second);
	expect(await tails.marker(first.conversationId, undefined, readFirst)).toBe(first);
	expect(readFirst).toHaveBeenCalledOnce();
	expect(tails.markers).toBe(256);
	expect(await tails.marker(second.conversationId, undefined, readSecond)).toBe(second);
	expect(readSecond).toHaveBeenCalledOnce();
	expect(
		await tails.latest(first.conversationId, async () => {
			throw new Error("Retaining a head must not evict its tail");
		}),
	).toBe(first.id);
});

test("an older historical marker cannot replace the current cached head", async () => {
	const tails = new ConversationTails(),
		latest = marker(1);
	tails.apply([{ type: "entry", value: latest }]);
	const historical = { ...latest, id: idFromNumber<EntryId>(3), head: idFromNumber<EntryId>(3) };
	const read = vi.fn(async () => historical);
	expect(await tails.marker(latest.conversationId, historical.id, read)).toEqual(historical);
	expect(tails.markers).toBe(1);
	expect(
		await tails.marker(latest.conversationId, undefined, async () => {
			throw new Error("Current head should remain cached");
		}),
	).toBe(latest);
	expect(read).toHaveBeenCalledOnce();
});

test("empty tail and bounded head reads are cached without another storage lookup", async () => {
	const tails = new ConversationTails(),
		id = idFromNumber<ConversationId>(1);
	const tail = vi.fn(async () => undefined),
		head = vi.fn(async () => undefined);
	expect(await tails.latest(id, tail)).toBeUndefined();
	expect(await tails.latest(id, tail)).toBeUndefined();
	expect(await tails.marker(id, idFromNumber<EntryId>(2), head)).toBeUndefined();
	expect(await tails.marker(id, undefined, head)).toBeUndefined();
	expect(tail).toHaveBeenCalledOnce();
	expect(head).toHaveBeenCalledOnce();
	expect(tails.size).toBe(1);
	expect(tails.markers).toBe(1);
});
