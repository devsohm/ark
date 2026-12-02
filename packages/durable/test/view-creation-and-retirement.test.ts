import { expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@ark/core/context";
import { AgentDoc, MemoryStorage } from "../src/index.ts";
import { ConversationViews } from "../src/conversations/views.ts";
import { SessionImpl } from "../src/session/session.ts";

async function fixture() {
	const session = new SessionImpl(new MemoryStorage()),
		views = new ConversationViews(session);
	const conversation = await session.commit(
		(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
		context,
	);
	return { session, views, id: conversation.id };
}

test("closing a session from its view factory refuses the pending attachment", async () => {
	const { session, views, id } = await fixture();
	let closing: Promise<void> | undefined;
	const listener = { advance: vi.fn(), end: vi.fn() };
	try {
		await expect(
			views.attach(
				id,
				undefined,
				() => {
					closing = session.close(context);
					return listener;
				},
				context,
			),
		).rejects.toThrow("closed");
		await closing;
		expect(await session.closed).toEqual({ kind: "closed" });
		expect(listener.advance).not.toHaveBeenCalled();
		expect(listener.end).not.toHaveBeenCalled();
	} finally {
		await session.close(context);
	}
});

test("detaching and cancelling during view creation leaves no observer behind", async () => {
	const { session, views, id } = await fixture(),
		controller = new AbortController(),
		reason = new Error("Cancelled while creating the view"),
		listener = { advance: vi.fn(), end: vi.fn() };
	try {
		await expect(
			views.attach(
				id,
				undefined,
				(_value, detach) => {
					detach();
					controller.abort(reason);
					return listener;
				},
				withAbortSignal(controller.signal, context),
			),
		).rejects.toBe(reason);
		const reader = await views.watch(id, context);
		reader.start(async () => {});
		try {
			const entry = await session.commit((tx) => tx.appendEntry(id, { kind: "after-cancellation" }), context);
			await vi.waitFor(() => expect(reader.value.entries).toEqual([entry]));
			expect(listener.advance).not.toHaveBeenCalled();
		} finally {
			await reader.stop();
		}
	} finally {
		await session.close(context);
	}
});

test("a window beginning with the first saved entry has no earlier-history cursor", async () => {
	const { session, views, id } = await fixture();
	try {
		const entries = await session.commit(
			async (tx) => [await tx.appendEntry(id, { kind: "first" }), await tx.appendEntry(id, { kind: "second" })],
			context,
		);
		const first = entries[0];
		if (!first) throw new Error("Missing first entry");
		const reader = await views.watch(id, context, { from: first.id, min: 2, max: 4 });
		reader.start(async () => {});
		try {
			expect(reader.value.entries).toEqual(entries);
			expect(reader.value.before).toBeUndefined();
			const next = await session.commit((tx) => tx.appendEntry(id, { kind: "third" }), context);
			await vi.waitFor(() => expect(reader.value.entries).toEqual([...entries, next]));
			expect(reader.value.before).toBeUndefined();
		} finally {
			await reader.stop();
		}
	} finally {
		await session.close(context);
	}
});

test("a view publishes only the final document when a transaction retires an intermediate replacement", async () => {
	const { session, views, id } = await fixture();
	try {
		await session.commit(async (tx) => {
			(await tx.doc(AgentDoc, id)).tools = ["before"];
		}, context);
		const reader = await views.watch(id, context),
			seen: unknown[] = [];
		reader.start(async (frame) => {
			if (frame.kind === "value") seen.push(frame.value.docs[AgentDoc.definition.kind]);
		});
		try {
			await session.commit(async (tx) => {
				await tx.retireDoc(AgentDoc, id);
				(await tx.doc(AgentDoc, id)).tools = ["intermediate"];
				await tx.retireDoc(AgentDoc, id);
				(await tx.doc(AgentDoc, id)).tools = ["final"];
			}, context);
			expect(reader.value.docs[AgentDoc.definition.kind]?.tools).toEqual(["final"]);
			await vi.waitFor(() => expect(seen).toEqual([expect.objectContaining({ tools: ["final"] })]));
			expect((await session.snapshot(AgentDoc, id, context))?.tools).toEqual(["final"]);
		} finally {
			await reader.stop();
		}
	} finally {
		await session.close(context);
	}
});
