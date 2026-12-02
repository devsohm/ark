import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { applyImmutable, type Op } from "@ark/core/json-changes";
import { expect, test } from "vitest";
import { conversationViews } from "../src/conversations/views.ts";
import {
	AgentDoc,
	createRegistry,
	Runtime,
	MemoryStorage,
	type ConversationId,
	type ConversationView,
	type Report,
} from "../src/index.ts";

test("conversation observers can replay an array splice inside a projected document", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	try {
		const conversation = await runtime.root(context);
		await conversation.commit(async (tx) => {
			(await tx.doc(AgentDoc, conversation.id)).tools = ["read", "write", "bash"];
		}, context);
		let current: ConversationView | undefined;
		const frames: (readonly Op[])[] = [];
		const observation = await runtime.observeConversation(
			conversation.id,
			{
				advance(frame) {
					if (frame.kind !== "value" || current === undefined) throw new Error("Missing initial view");
					current = applyImmutable(current, frame.ops);
					expect(current).toEqual(frame.value);
					frames.push(frame.ops);
				},
				end() {},
			},
			context,
		);
		current = observation.value;
		try {
			await conversation.commit(async (tx) => {
				const agent = await tx.doc(AgentDoc, conversation.id);
				if (!Array.isArray(agent.tools)) throw new Error("Expected an explicit tool list");
				agent.tools.splice(1, 1, "edit", "grep");
			}, context);
			expect(frames).toHaveLength(1);
			expect(frames[0]?.length).toBeGreaterThan(0);
			for (const operation of frames[0] ?? [])
				expect(operation.slice(0, 2)).toEqual(["p", ["docs", AgentDoc.definition.kind, "tools"]]);
			expect(current.docs[AgentDoc.definition.kind]?.tools).toEqual(["read", "edit", "grep", "bash"]);
		} finally {
			observation.detach();
		}
	} finally {
		await runtime.close(context);
	}
});

test.each([false, true])(
	"a direct view observer failure leaves other viewers and shutdown usable, asynchronous=%s",
	async (asynchronous) => {
		const reports: Report[] = [];
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry: createRegistry(), onReport: (report) => reports.push(report) },
			context,
		);
		const advanceFailure = new Error("View delivery unavailable");
		const endFailure = new Error("View cleanup unavailable");
		let deliveries = 0;
		try {
			const conversation = await runtime.root(context);
			const views = conversationViews(runtime);
			expect(() => conversationViews({})).toThrow("Not a Runtime");
			await views.attach(
				conversation.id,
				{ min: 1, max: 4 },
				() => ({
					advance() {
						deliveries++;
						if (asynchronous) return Promise.reject(advanceFailure);
						throw advanceFailure;
					},
					end() {
						if (asynchronous) return Promise.reject(endFailure);
						throw endFailure;
					},
				}),
				context,
			);
			const watch = await conversation.watch(context);
			const snapshots: string[][] = [];
			watch.start(async (frame) => {
				if (frame.kind === "value") snapshots.push(frame.value.entries.map((entry) => entry.kind));
			});
			try {
				for (const kind of ["visible-one", "visible-two"])
					await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind }), context);
				await expect.poll(() => snapshots.at(-1)).toEqual(["visible-one", "visible-two"]);
				await expect.poll(() => reports.map((report) => report.error)).toEqual([advanceFailure, advanceFailure]);
				expect(deliveries).toBe(2);
				await runtime.close(context);
				expect(await watch.closed).toEqual({ kind: "ended" });
				await expect
					.poll(() => reports.map((report) => report.error))
					.toEqual([advanceFailure, advanceFailure, endFailure]);
			} finally {
				await watch.stop();
			}
		} finally {
			await runtime.close(context);
		}
	},
);

test.each([false, true])("an observer failure detaches only that observer, asynchronous=%s", async (asynchronous) => {
	const reports: Report[] = [];
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry(), onReport: (report) => reports.push(report) },
		context,
	);
	const failure = new Error("observer failed"),
		endFailure = new Error("observer end failed");
	let calls = 0;
	const ended: unknown[] = [],
		received: string[][] = [];
	try {
		const conversation = await runtime.root(context);
		const failed = await runtime.observeConversation(
			conversation.id,
			{
				advance() {
					calls++;
					if (asynchronous) return Promise.reject(failure);
					throw failure;
				},
				end(value) {
					ended.push(value);
					throw endFailure;
				},
			},
			context,
		);
		const retained = await runtime.observeConversation(
			conversation.id,
			{
				advance(value) {
					if (value.kind === "value") received.push(value.value.entries.map((entry) => entry.kind));
				},
				end() {},
			},
			context,
		);
		try {
			await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "first" }), context);
			await expect.poll(() => ended.length).toBe(1);
			await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "second" }), context);
			expect(calls).toBe(1);
			expect(ended).toEqual([{ kind: "listener_error", error: failure }]);
			expect(received).toEqual([["first"], ["first", "second"]]);
			expect(reports.map((report) => report.error)).toEqual([failure, endFailure]);
			failed.detach();
		} finally {
			retained.detach();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a rejected watch listener and a throwing close observer cannot prevent session cleanup", async () => {
	const reports: Report[] = [];
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry(), onReport: (report) => reports.push(report) },
		context,
	);
	const failure = new Error("watch listener failed"),
		closeFailure = new Error("close observer failed");
	const conversation = await runtime.root(context);
	const watch = await conversation.watch(context);
	watch.start(async () => {
		throw failure;
	});
	const ended: unknown[] = [];
	await runtime.observeConversation(
		conversation.id,
		{
			advance() {},
			end(value) {
				ended.push(value);
				throw closeFailure;
			},
		},
		context,
	);
	try {
		await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "visible" }), context);
		expect(await watch.closed).toEqual({ kind: "listener_error", error: failure });
		await runtime.close(context);
		expect(ended).toEqual([{ kind: "failed", error: expect.any(Error) }]);
		expect(reports.map((report) => report.error)).toEqual([failure, closeFailure]);
	} finally {
		await watch.stop();
		await runtime.close(context);
	}
});

test("conversation views reject a rolled-back conversation and invalid resume positions", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	try {
		const conversation = await runtime.root(context);
		let missing: ConversationId | undefined;
		const rollback = new Error("rollback");
		await expect(
			runtime.commit(async (tx) => {
				missing = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
				throw rollback;
			}, context),
		).rejects.toBe(rollback);
		if (missing === undefined) throw new Error("No rolled-back conversation ID");
		await expect(runtime.observeConversation(missing, { advance() {}, end() {} }, context)).rejects.toThrow(
			"does not exist",
		);
		const entry = await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "resume" }), context);
		for (const invalid of [NaN, Infinity, 0.5]) {
			const window = { from: entry.id, min: 1 };
			Reflect.set(window, "from", invalid);
			await expect(conversation.watch(context, window)).rejects.toBeInstanceOf(RangeError);
		}
	} finally {
		await runtime.close(context);
	}
});

test("view frames replay string trimming and reordered built-in document arrays", async () => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	try {
		const conversation = await runtime.root(context);
		await conversation.commit(async (tx) => {
			const agent = await tx.doc(AgentDoc, conversation.id);
			agent.instructions = "first\nsecond\nthird";
			agent.tools = ["read", "write", "bash"];
		}, context);
		let current: ConversationView | undefined;
		const states: ConversationView[] = [];
		const observation = await runtime.observeConversation(
			conversation.id,
			{
				advance(call) {
					if (call.kind !== "value" || !current) throw new Error("Missing initial view");
					current = applyImmutable(current, call.ops);
					expect(current).toEqual(call.value);
					states.push(current);
				},
				end() {},
			},
			context,
		);
		current = observation.value;
		try {
			await conversation.commit(async (tx) => {
				const agent = await tx.doc(AgentDoc, conversation.id);
				agent.instructions = agent.instructions!.slice(6);
				if (!Array.isArray(agent.tools)) throw new Error("Expected a tool list");
				agent.tools.reverse();
			}, context);
			await conversation.commit(async (tx) => {
				const agent = await tx.doc(AgentDoc, conversation.id);
				agent.instructions = "replacement";
				agent.tools = ["bash"];
			}, context);
			expect(states).toHaveLength(2);
			expect(states[0]?.docs[AgentDoc.definition.kind]).toMatchObject({
				instructions: "second\nthird",
				tools: ["bash", "write", "read"],
			});
			expect(states[1]?.docs[AgentDoc.definition.kind]).toMatchObject({ instructions: "replacement", tools: ["bash"] });
		} finally {
			observation.detach();
		}
	} finally {
		await runtime.close(context);
	}
});
