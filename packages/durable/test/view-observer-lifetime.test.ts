import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@ark/core/context";
import { expect, test } from "vitest";
import { AgentDoc, createRegistry, defineTask, MemoryStorage, Runtime, type ConversationView } from "../src/index.ts";

test("an observer retains its current revision without retaining its attachment context or first revision", async () => {
	setFlagsFromString("--expose_gc");
	const collect: () => Promise<void> = runInNewContext("() => gc({ execution: 'async', type: 'major' })");
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	const task = defineTask({
		name: "inspection-only",
		version: 1,
		initial: () => ({ phase: "run" as const }),
		phases: {
			run: async () => {
				throw new Error("Inspection must not run a task");
			},
		},
		abort: async () => {},
	});
	try {
		const root = await runtime.root(context);
		async function attach() {
			const a = withAbortSignal(new AbortController().signal, context),
				b = withAbortSignal(new AbortController().signal, context);
			const view = await runtime.observeConversation(root.id, { advance() {}, end() {} }, a);
			const graph = await runtime.observeTaskGraph({ advance() {}, end() {} }, b);
			return {
				release: [view.detach, graph.detach],
				values: [new WeakRef(view.value), new WeakRef(graph.value)],
				contexts: [new WeakRef(a), new WeakRef(b)],
			};
		}
		const attached = await attach();
		try {
			await root.commit(async (tx) => {
				await tx.appendEntry(root.id, { kind: "new revision" });
				await tx.createTask(task, null, { ownership: { kind: "conversation" }, conversationId: root.id });
			}, context);
			for (let count = 0; count < 4; count++) {
				await new Promise<void>((resolve) => setImmediate(resolve));
				await collect();
			}
			expect(attached.values.map((value) => value.deref() === undefined)).toEqual([true, true]);
			expect(attached.contexts.map((value) => value.deref() === undefined)).toEqual([true, true]);
		} finally {
			for (const release of attached.release) release();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a reader hydrates documents again if the last observer leaves while its entry window loads", async () => {
	const writeStarted = Promise.withResolvers<void>(),
		publish = Promise.withResolvers<void>(),
		scanStarted = Promise.withResolvers<void>(),
		finishScan = Promise.withResolvers<void>();
	class Storage extends MemoryStorage {
		holdWrite = false;
		holdScan = false;
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			if (this.holdWrite) {
				writeStarted.resolve();
				await publish.promise;
			}
			return super.commit(...args);
		}
		override async scanEntries(...args: Parameters<MemoryStorage["scanEntries"]>) {
			if (this.holdScan) {
				scanStarted.resolve();
				await finishScan.promise;
			}
			return super.scanEntries(...args);
		}
	}
	const storage = new Storage(),
		runtime = await Runtime.open(storage, { models: createModels(), registry: createRegistry() }, context);
	try {
		const root = await runtime.root(context);
		await root.configure({ thinkingLevel: "low" }, context);
		const old = await runtime.observeConversation(root.id, { advance() {}, end() {} }, context);
		storage.holdWrite = true;
		const writing = root.configure({ thinkingLevel: "high" }, context);
		await writeStarted.promise;
		storage.holdScan = true;
		let current: ConversationView | undefined;
		const reading = runtime.observeConversation(
			root.id,
			{
				advance(frame) {
					if (frame.kind === "value") current = frame.value;
				},
				end() {},
			},
			context,
		);
		await scanStarted.promise;
		old.detach();
		publish.resolve();
		await writing;
		finishScan.resolve();
		const reader = await reading;
		try {
			await root.commit((tx) => tx.appendEntry(root.id, { kind: "after attach" }), context);
			expect([
				reader.value.docs[AgentDoc.definition.kind]?.thinkingLevel,
				current?.docs[AgentDoc.definition.kind]?.thinkingLevel,
			]).toEqual(["high", "high"]);
		} finally {
			reader.detach();
		}
	} finally {
		publish.resolve();
		finishScan.resolve();
		await runtime.close(context);
	}
});
