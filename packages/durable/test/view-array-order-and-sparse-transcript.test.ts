import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { applyImmutable, type Op } from "@ark/core/json-changes";
import { expect, test } from "vitest";
import {
	AgentDoc,
	ConversationTranscript,
	createRegistry,
	Runtime,
	MemoryStorage,
	type ConversationView,
} from "../src/index.ts";

test("remerging a sparse gap publishes a fresh revision and filling it excludes other conversations", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	try {
		const root = await runtime.root(context);
		const { first, missing, last } = await root.commit(async (tx) => {
			const other = await tx.createConversation({ ownership: { kind: "ownerless" } });
			const first = await tx.appendEntry(root.id, { kind: "opening" });
			const missing = await tx.appendEntry(root.id, { kind: "missed-during-disconnect" });
			await tx.appendEntry(other.id, { kind: "another-conversation" });
			const last = await tx.appendEntry(root.id, { kind: "latest" });
			return { first, missing, last };
		}, context);
		let reads = 0;
		const transcript = new ConversationTranscript(async (query, limit, ctx) => {
			reads++;
			return root.entries(query, limit, undefined, ctx);
		});
		const shared = { conversation: { id: root.id }, docs: {} };
		transcript.merge({ ...shared, entries: [first] });
		const tail: ConversationView = { ...shared, entries: [last], before: missing.id };
		const disconnected = transcript.merge(tail);
		expect(disconnected.items).toEqual([
			{ kind: "entry", entry: first },
			{ kind: "gap", after: first.id, upTo: last.id },
			{ kind: "entry", entry: last },
		]);
		const remerged = transcript.merge(tail);
		expect(remerged).not.toBe(disconnected);
		expect(remerged.items).not.toBe(disconnected.items);
		expect(remerged).toEqual(disconnected);
		const gap = disconnected.items.find((item) => item.kind === "gap");
		if (!gap || gap.kind !== "gap") throw new Error("The disconnected window must contain a history gap");
		const filled = await transcript.fillGap(gap, context);
		expect(filled.items).toEqual([first, missing, last].map((entry) => ({ kind: "entry", entry })));
		expect(reads).toBe(1);
		expect(await transcript.fillGap(gap, context)).toBe(filled);
		expect(reads).toBe(1);
	} finally {
		await runtime.close(context);
	}
});

test("a mounted agent's extension reorder is delivered as a replayable array permutation", async () => {
	const registry = createRegistry();
	const extensions = ["first", "second", "third"].map((name) => ({ name }));
	for (const extension of extensions) registry.install(extension);
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const root = await runtime.root(context, { agent: { extensions } });
		const frames: { value: ConversationView; ops: readonly Op[] }[] = [];
		const observation = await runtime.observeConversation(
			root.id,
			{
				advance(call) {
					if (call.kind === "value") frames.push({ value: call.value, ops: call.ops });
				},
				end() {},
			},
			context,
		);
		try {
			const before = observation.value;
			await root.commit(async (tx) => {
				const agent = await tx.doc(AgentDoc, root.id);
				if (!Array.isArray(agent.extensions)) throw new Error("The fixture must configure three extensions");
				agent.extensions.reverse();
			}, context);
			expect(frames).toHaveLength(1);
			const frame = frames[0];
			if (!frame) throw new Error("The reordered document must produce a view frame");
			expect(frame.ops).toContainEqual(["m", ["docs", AgentDoc.definition.kind, "extensions"], [2, 1, 0]]);
			expect(frame.value.docs[AgentDoc.definition.kind]?.extensions).toEqual(["third", "second", "first"]);
			expect(applyImmutable(before, frame.ops)).toEqual(frame.value);
			expect(before.docs[AgentDoc.definition.kind]?.extensions).toEqual(["first", "second", "third"]);
		} finally {
			observation.detach();
		}
	} finally {
		await runtime.close(context);
	}
});
