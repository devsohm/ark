import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { afterEach, expect, test, vi } from "vitest";
import { defineDoc, MemoryStorage, type ConversationId, type EntryId } from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";

afterEach(() => vi.useRealTimers());

test("history readers wait for the atomic creation and first append of a conversation", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	class DelayedStorage extends MemoryStorage {
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			entered.resolve();
			await release.promise;
			return super.commit(...args);
		}
	}
	const session = new SessionImpl(new DelayedStorage());
	let conversation: ConversationId | undefined, entry: EntryId | undefined;
	const pending = session.commit(async (tx) => {
		conversation = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
		entry = (await tx.appendEntry(conversation, { kind: "first", head: "self" })).id;
	}, context);
	try {
		await entered.promise;
		if (conversation === undefined || entry === undefined) throw new Error("The transaction did not create history");
		let visible = false,
			markerVisible = false;
		const latest = session.latestEntryId(conversation, context).then((value) => {
			visible = true;
			return value;
		});
		const marker = session.latestHeadMarker(conversation, undefined, context);
		const gatedMarker = session.lineStorage.findLatestHeadMarker(conversation, entry, context).then((value) => {
			markerVisible = true;
			return value;
		});
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(visible).toBe(false);
		expect(markerVisible).toBe(false);
		expect(session.lineSizes.unpublished).toBeGreaterThan(0);
		release.resolve();
		await pending;
		expect(await latest).toBe(entry);
		expect(await marker).toMatchObject({ id: entry, head: entry });
		expect(await gatedMarker).toMatchObject({ id: entry, head: entry });
		expect(session.lineSizes).toEqual({ outstanding: 0, unpublished: 0, reads: 0 });
	} finally {
		release.resolve();
		await pending;
		await session.close(context);
	}
});

test("read-only sessions read history directly without allocating mutable caches", async () => {
	const storage = new MemoryStorage(),
		writer = new SessionImpl(storage);
	const saved = await writer.commit(async (tx) => {
		const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
		const entry = await tx.appendEntry(conversation.id, { kind: "note", head: "self" });
		return { conversation, entry };
	}, context);
	const reader = new SessionImpl(storage, Date.now, () => undefined, undefined, true);
	try {
		expect(await reader.latestEntryId(saved.conversation.id, context)).toBe(saved.entry.id);
		expect(await reader.latestHeadMarker(saved.conversation.id, undefined, context)).toMatchObject({
			id: saved.entry.id,
			head: saved.entry.id,
		});
		expect(reader.lineSizes).toEqual({ outstanding: 0, unpublished: 0, reads: 0 });
		expect(reader.documentCacheSizes).toMatchObject({ cached: 0, held: 0, tails: 0 });
	} finally {
		await reader.close(context);
		await writer.close(context);
	}
});

test("failed host clock and retention callbacks leave committed documents readable and deferred writes flush on close", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(1800000000000);
	const unavailable = () => {
		throw new Error("Host settings are unavailable");
	};
	const counter = defineDoc({
		kind: "fallback-counter",
		scope: "session",
		version: 1,
		initial: () => ({ value: 0 }),
		checkpointWhen: () => false,
	});
	class ClosingStorage extends MemoryStorage {
		finalValue: unknown;
		override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
			const document = await this.findDocument(
				{ kind: counter.definition.kind, scope: { kind: "session" } },
				"current",
				ctx,
			);
			if (!document) throw new Error("The counter was not persisted");
			this.finalValue = (await this.document(document.id, "current", ctx))?.value;
			await super.close(ctx);
		}
	}
	const storage = new ClosingStorage(),
		session = new SessionImpl(storage, unavailable, unavailable, undefined, false, unavailable);
	try {
		await session.commit((tx) => tx.doc(counter), context);
		await session.commit(
			async (tx) => {
				(await tx.doc(counter)).value = 1;
			},
			context,
			{ persistence: { kind: "deferred" } },
		);
		expect(await session.snapshot(counter, context)).toEqual({ value: 1 });
		await session.close(context);
		expect(storage.finalValue).toEqual({ value: 1 });
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		await session.close(context);
	}
});
