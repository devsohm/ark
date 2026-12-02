import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@ark/ai";
import { InlineCodemodeSandbox, loadQuickJSWasm } from "@ark/codemode";
import { BACKGROUND_CONTEXT as context, awaitWithContext, type Context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	createRegistry,
	createSession,
	ConversationBusy,
	CompactionTask,
	defineDoc,
	defineSignal,
	defineTask,
	defineTool,
	GenerationTask,
	Runtime,
	hook,
	hookTask,
	LiveDoc,
	MemoryStorage,
	ResetEntry,
	StorageRequestError,
	ToolResultEntry,
	ToolTask,
	type ConversationId,
	type DocumentId,
	type SubmissionId,
	type TaskId,
	type TaskRuntime,
	type Tx,
} from "../src/index.ts";
import { seqFromNumber } from "../src/identifiers.ts";
import { CodemodeStoreDoc, createCodemodeExtension } from "../src/codemode/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { SessionImpl } from "../src/session/session.ts";
import { openNodeSqliteDatabase, openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { SqliteStorage } from "../src/storage/sqlite/storage.ts";

const Counter = defineDoc({
	kind: "runtime-boundary-counter",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});
const TaskCounter = defineDoc({
	kind: "runtime-boundary-task-counter",
	version: 1,
	scope: "task",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});

test("missing document owners reject the whole transaction and leave later commits usable", async () => {
	const storage = new MemoryStorage(),
		session = createSession(storage),
		missingConversation = await storage.mintId<ConversationId>(),
		missingTask = await storage.mintId<TaskId>();
	try {
		for (const acquire of [
			(tx: Tx) => tx.doc(Counter, missingConversation),
			(tx: Tx) => tx.doc(TaskCounter, missingTask),
		]) {
			await expect(
				session.commit(async (tx) => {
					await tx.createConversation({ ownership: { kind: "ownerless" } });
					await acquire(tx);
				}, context),
			).rejects.toThrow(/does not exist/);
		}
		expect((await storage.scanConversations({}, 10, undefined, context)).items).toEqual([]);
		expect(await session.snapshot(Counter, missingConversation, context)).toBeUndefined();
		expect(await session.snapshot(TaskCounter, missingTask, context)).toBeUndefined();
		const conversation = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			(await tx.doc(Counter, conversation.id)).count = 7;
			return conversation;
		}, context);
		expect(await session.snapshot(Counter, conversation.id, context)).toEqual({ count: 7 });
	} finally {
		await session.close(context);
	}
});

test("escaped transaction handles reject later reads, writes and retirements", async () => {
	const storage = new MemoryStorage(),
		session = createSession(storage);
	let escaped: Tx | undefined;
	try {
		const conversation = await session.commit(async (tx) => {
			escaped = tx;
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			(await tx.doc(Counter, conversation.id)).count = 3;
			return conversation;
		}, context);
		if (!escaped) throw new Error("The transaction callback did not run");
		await expect(escaped.conversation(conversation.id)).rejects.toThrow(/settled/);
		await expect(escaped.appendEntry(conversation.id, { kind: "late" })).rejects.toThrow(/settled/);
		await expect(escaped.retireDoc(Counter, conversation.id)).rejects.toThrow(/settled/);
		expect(await session.snapshot(Counter, conversation.id, context)).toEqual({ count: 3 });
		expect((await storage.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items).toEqual([]);
	} finally {
		await session.close(context);
	}
});

test("busy continuation and stale write rejection leave the committed conversation intact", async () => {
	const storage = new MemoryStorage(),
		models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	models.setProvider(provider.provider);
	provider.setResponses([
		async () => {
			entered.resolve();
			await release.promise;
			return fauxAssistantMessage("Completed answer");
		},
	]);
	const runtime = await Runtime.open(
		storage,
		{ models, registry, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		expect(await runtime.submission(await storage.mintId<SubmissionId>(), context)).toBeUndefined();
		const input = await conversation.submit({ type: "input", content: "Complete this request" }, context);
		await entered.promise;
		await expect(conversation.submit({ type: "continue" }, context)).rejects.toBeInstanceOf(ConversationBusy);
		release.resolve();
		const settled = await input.wait(context);
		if (settled.type !== "input" || settled.status !== "done") throw new Error("The original input did not complete");
		await runtime.waitForIdle(context);
		await conversation.reset(undefined, context);
		const stale = await conversation.submit(
			{
				type: "write",
				entry: {
					kind: "stale-write",
					head: settled.entry,
					model: [{ role: "user", content: "Stale context", timestamp: 1 }],
				},
			},
			context,
		);
		expect(await stale.wait(context)).toMatchObject({ status: "unanswered", reason: "stale" });
		expect(
			(await conversation.entries({}, 20, undefined, context)).items.some((entry) => entry.kind === "stale-write"),
		).toBe(false);
		expect(provider.state.callCount).toBe(1);
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("aborting blocking compaction settles its waiting generation without sending the oversized request", async () => {
	const models = createModels(),
		provider = fauxProvider({ models: [{ id: "small", contextWindow: 2000, maxTokens: 500 }] }),
		registry = createRegistry(),
		entered = Promise.withResolvers<TaskId>(),
		release = Promise.withResolvers<void>();
	models.setProvider(provider.provider);
	registry.install({
		name: "runtime-boundary-compactor",
		hooks: [
			hook(CompactionTask, {
				async beforeCompact(_input, api, call) {
					entered.resolve(api.taskId);
					await awaitWithContext(release.promise, call);
					return { kind: "summary", summary: "Unused summary" };
				},
			}),
		],
	});
	provider.setResponses([fauxAssistantMessage("old ".repeat(600)), fauxAssistantMessage("Must remain unused")]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry,
			settings: {
				retry: { enabled: false },
				compaction: { enabled: true, reserveTokens: 500, keepRecentTokens: 200, backgroundTokens: 0 },
			},
		},
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "small" } } });
		expect(
			await (await conversation.submit({ type: "input", content: "old ".repeat(600) }, context)).wait(context),
		).toMatchObject({ status: "done" });
		const input = await conversation.submit({ type: "input", content: "new ".repeat(400) }, context);
		const compaction = await entered.promise;
		await runtime.abortTask(compaction, context);
		expect(await input.wait(context)).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: "Compaction was aborted",
		});
		await runtime.waitForIdle(context);
		expect((await runtime.getTask(compaction, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "aborted" },
		});
		expect(provider.state.callCount).toBe(1);
		expect(provider.getPendingResponseCount()).toBe(1);
		expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.compactions).toBeUndefined();
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("deferred changes ignore untouched companions and persist a complete value after the operation queue fills", async () => {
	const Many = defineDoc<{ values: Record<string, number> }>({
		kind: "runtime-boundary-many",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		initial: () => ({ values: Object.fromEntries(Array.from({ length: 10800 }, (_, index) => [`key${index}`, -1])) }),
		checkpointWhen: () => true,
	});
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	try {
		const conversation = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await tx.doc(Many, conversation.id);
			await tx.doc(Counter, conversation.id);
			return conversation;
		}, context);
		const record = await storage.findDocument(
			{ kind: Many.definition.kind, scope: { kind: "conversation", conversationId: conversation.id } },
			"current",
			context,
		);
		if (!record) throw new Error("The initial document was not stored");
		for (let batch = 0; batch < 12; batch++)
			await session.commit(
				async (tx) => {
					await tx.doc(Counter, conversation.id);
					const many = await tx.doc(Many, conversation.id);
					for (let index = batch * 900; index < (batch + 1) * 900; index++) many.values[`key${index}`] = index;
				},
				context,
				{ persistence: { kind: "deferred", withinMs: Infinity } },
			);
		expect((await storage.document(record.id, "current", context))?.value).toEqual({
			values: Object.fromEntries(Array.from({ length: 10800 }, (_, index) => [`key${index}`, -1])),
		});
		const visible = await session.snapshot(Many, conversation.id, context);
		const expected = {
			values: Object.fromEntries(Array.from({ length: 10800 }, (_, index) => [`key${index}`, index])),
		};
		expect(visible).toEqual(expected);
		await session.unloadDocuments();
		expect((await storage.document(record.id, "current", context))?.value).toEqual(expected);
		expect(await session.snapshot(Counter, conversation.id, context)).toEqual({ count: 0 });
	} finally {
		await session.close(context);
	}
});

test.each([
	{ boundary: "reset", queued: false },
	{ boundary: "reset", queued: true },
	{ boundary: "terminate", queued: true },
	{ boundary: "failed-review", queued: false },
] as const)(
	"a $boundary tool boundary settles the current input and handles queued input=$queued",
	async ({ boundary, queued }) => {
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry(),
			entered = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		models.setProvider(provider.provider);
		const Review = defineTask<null, { phase: "review" }, null>({
			name: "runtime-boundary-review",
			version: 1,
			initial: () => ({ phase: "review" }),
			phases: {
				async review(_task, runtime, call) {
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "failed", error: { message: "Review unavailable" } } }),
						call,
					);
				},
			},
			async abort() {},
		});
		registry.install({
			name: "runtime-boundary-work",
			tasks: [Review],
			tools: [
				defineTool({
					name: "work",
					description: "Finish one unit of work",
					parameters: Type.Object({}),
					async execute(_args, _api, call) {
						entered.resolve();
						await awaitWithContext(release.promise, call);
						return {
							output: [{ type: "text", text: "Work finished" }],
							...(boundary === "terminate" ? { control: { terminate: true } } : {}),
						};
					},
				}),
			],
			...(boundary === "failed-review"
				? { hooks: [hook(GenerationTask, { afterTools: () => ({ tasks: [hookTask(Review, null)] }) })] }
				: {}),
		});
		provider.setResponses([
			fauxAssistantMessage([fauxToolCall("work", {}, { id: "boundary-work" })], { stopReason: "toolUse" }),
			(request) => {
				if (boundary === "reset") expect(request.messages.some((message) => message.role === "assistant")).toBe(false);
				return fauxAssistantMessage("The remaining request completed");
			},
		]);
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models, registry, settings: { compaction: { enabled: false } } },
			context,
		);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			const original = await conversation.submit({ type: "input", content: "Do the original work" }, context);
			await entered.promise;
			if (boundary === "reset") await conversation.reset(undefined, context);
			const next = queued
				? await conversation.submit({ type: "input", content: "Do the next request", whenBusy: "followUp" }, context)
				: undefined;
			release.resolve();
			expect(await original.wait(context)).toMatchObject(
				boundary === "reset" ? { status: "unanswered", reason: "reset" } : { status: "done" },
			);
			if (next) expect(await next.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			if (boundary === "failed-review") {
				const reviews = await runtime.commit(
					(tx) => tx.scanTasks({ conversationId: conversation.id, kind: Review.definition.name }, 10),
					context,
				);
				expect(reviews.items.map((review) => review.state)).toEqual([
					{ status: "terminal", outcome: { status: "failed", error: { message: "Review unavailable" } } },
				]);
			}
			expect(provider.state.callCount).toBe(boundary === "reset" && !queued ? 1 : 2);
			if (boundary === "reset")
				expect((await conversation.entries({}, 20, undefined, context)).items.filter(ResetEntry.is)).toHaveLength(1);
			const live = await runtime.snapshot(LiveDoc, conversation.id, context);
			if (boundary === "reset") {
				expect(live?.runFailure).toMatchObject({ reason: "reset" });
				expect(live?.run).toBeUndefined();
				expect(live?.tools).toBeUndefined();
				expect(live?.generation).toBeUndefined();
			} else expect(live).toEqual({});
		} finally {
			release.resolve();
			await runtime.close(context);
		}
	},
);

test("prepared memory commits reject stale sequence numbers without consuming the next commit", async () => {
	const storage = new MemoryStorage();
	try {
		const first = storage.prepareCommit([]);
		expect(first.apply()).toBe(seqFromNumber(1));
		expect(first.apply()).toBe(seqFromNumber(1));
		expect(() => storage.prepareCommit([], seqFromNumber(1))).toThrow(/sequence/);
		expect(storage.prepareCommit([]).apply()).toBe(seqFromNumber(2));
	} finally {
		await storage.close(context);
	}
});

test("a base checkpoint repairs a stale prepared delta applied across a version change", async () => {
	const storage = new MemoryStorage();
	try {
		const id = await storage.mintId<DocumentId>();
		const created = storage.prepareCommit([
			{
				type: "document.create",
				record: { id, kind: "settings", scope: { kind: "session" } },
				content: { kind: "base", version: 1, value: { count: 1 } },
			},
		]);
		const createdAt = created.apply();
		const stale = storage.prepareCommit([
			{ type: "document.change", id, content: { kind: "delta", version: 1, ops: [["s", ["count"], 2]] } },
		]);
		storage
			.prepareCommit([{ type: "document.change", id, content: { kind: "base", version: 2, value: { count: 3 } } }])
			.apply();
		stale.apply();
		await expect(storage.document(id, "current", context)).rejects.toThrow(/version boundary without a base/);
		storage
			.prepareCommit([{ type: "document.change", id, content: { kind: "base", version: 3, value: { count: 4 } } }])
			.apply();
		expect(await storage.document(id, "current", context)).toMatchObject({
			record: { id, createdAt },
			version: 3,
			value: { count: 4 },
			deltasSinceBase: 0,
		});
	} finally {
		await storage.close(context);
	}
});

test.each(["commit", "open"] as const)("SQLite reports a removed metadata row during %s", async (operation) => {
	const database = await openNodeSqliteDatabase(":memory:"),
		storage = await SqliteStorage.open(database);
	try {
		await database.run("DELETE FROM durable_metadata");
		await expect(
			operation === "commit" ? storage.commit([[]], () => {}, context) : SqliteStorage.open(database),
		).rejects.toThrow(/metadata is missing/);
		if (operation === "open") await expect(database.get("SELECT 1")).rejects.toThrow();
		else expect(await database.get("SELECT COUNT(*) AS count FROM conversations")).toEqual({ count: 0 });
	} finally {
		await storage.close(context);
	}
});

test("SQLite rejects a head lookup for an unknown conversation without closing storage", async () => {
	const storage = await SqliteStorage.open(await openNodeSqliteDatabase(":memory:"));
	try {
		const missing = await storage.mintId<ConversationId>();
		await expect(storage.findLatestHeadMarker(missing, undefined, context)).rejects.toBeInstanceOf(StorageRequestError);
		expect(await storage.commit([[]], () => {}, context)).toEqual({ kind: "stored", stored: 1 });
	} finally {
		await storage.close(context);
	}
});

test("a SQLite query failure while copying a fork rolls back its records and fails the session", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-runtime-copy-fault-")),
		path = join(directory, "session.sqlite"),
		database = await openNodeSqliteDatabase(path),
		storage = await SqliteStorage.open(database),
		session = createSession(storage);
	const Rewindable = defineDoc({
		kind: "runtime-boundary-fork",
		version: 1,
		scope: "conversation",
		history: "rewindable",
		fork: "asOf",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	try {
		const saved = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			(await tx.doc(Rewindable, conversation.id)).count = 5;
			const entry = await tx.appendEntry(conversation.id, { kind: "fork-cutoff" });
			return { conversation, entry };
		}, context);
		await database.run("DROP TABLE document_revisions");
		const failure = expect.objectContaining({
			message: expect.stringContaining("Document copy"),
			cause: expect.objectContaining({ message: expect.stringContaining("document_revisions") }),
		});
		await expect(
			session.commit(
				(tx) => tx.forkConversation(saved.conversation.id, saved.entry.id, { ownership: { kind: "ownerless" } }),
				context,
			),
		).rejects.toEqual(failure);
		expect(await session.closed).toMatchObject({
			kind: "failed",
			error: failure,
		});
		const reopened = await openNodeSqliteStorage(path);
		try {
			expect((await reopened.scanConversations({}, 10, undefined, context)).items).toEqual([saved.conversation]);
			expect(
				(await reopened.scanEntries({ conversationId: saved.conversation.id }, 10, undefined, context)).items,
			).toEqual([saved.entry]);
		} finally {
			await reopened.close(context);
		}
	} finally {
		await session.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test("task settlement cancels outstanding runtime timers before their callbacks can run", async () => {
	const timers: { delay: number; active: boolean; fire(): void }[] = [],
		callbacks: string[] = [],
		registered = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "runtime-boundary-timer",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime, call) {
				runtime.setTimer(() => callbacks.push("during"), 113);
				runtime.setTimer(() => callbacks.push("expired"), 123456);
				registered.resolve();
				await awaitWithContext(finish.promise, call);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), call);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "runtime-boundary-timer", tasks: [Work] });
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			registry,
			models: createModels(),
			setTimer(callback, delay) {
				const timer = {
					delay,
					active: true,
					fire() {
						if (!timer.active) return;
						timer.active = false;
						callback();
					},
				};
				timers.push(timer);
				return () => {
					timer.active = false;
				};
			},
		},
		context,
	);
	try {
		const conversation = await runtime.root(context);
		const id = await conversation.commit(
			(tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }),
			context,
		);
		runtime.resume();
		await registered.promise;
		const live = timers.find((timer) => timer.delay === 113),
			pending = timers.find((timer) => timer.delay === 123456);
		if (!live || !pending) throw new Error("The invocation timers were not registered");
		live.fire();
		expect(callbacks).toEqual(["during"]);
		finish.resolve();
		expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: null });
		await runtime.waitForIdle(context);
		await vi.waitFor(() => expect(pending.active).toBe(false));
		pending.fire();
		expect(callbacks).toEqual(["during"]);
	} finally {
		finish.resolve();
		await runtime.close(context);
	}
});

test("a paused abort stays unblocked in the task graph and settles if its implementation is removed", async () => {
	let executions = 0;
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "runtime-boundary-removed-abort",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run() {
				executions++;
			},
		},
		async abort(_task, runtime, call) {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), call);
		},
	});
	const registry = createRegistry(),
		extension = { name: "runtime-boundary-removed-abort", tasks: [Work] };
	registry.install(extension);
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const conversation = await runtime.root(context);
		const id = await conversation.commit(
			(tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }),
			context,
		);
		expect(await runtime.abortTask(id, context)).toBe("marked");
		const graph = await runtime.watchTaskGraph(context);
		try {
			expect(graph.value.tasks[String(id)]).toMatchObject({ abortRequested: true, state: { status: "pending" } });
			expect(graph.value.tasks[String(id)]?.blocked).toBeUndefined();
			registry.uninstall(extension);
			expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({
				status: "orphaned",
				reason: "missing_task",
			});
			expect(executions).toBe(0);
		} finally {
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("closing rejects queued runtime work while preserving the earlier admitted transaction", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-runtime-close-")),
		path = join(directory, "session.sqlite"),
		entered = Promise.withResolvers<void>(),
		blocked = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let captured: TaskRuntime<null, { phase: "hold" }, null, object> | undefined;
	const Work = defineTask<null, { phase: "hold" }, null>({
		name: "runtime-boundary-close",
		version: 1,
		initial: () => ({ phase: "hold" }),
		phases: {
			async hold(_task, runtime, call) {
				captured = runtime;
				entered.resolve();
				await awaitWithContext(new Promise<void>(() => {}), call);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "runtime-boundary-close", tasks: [Work] });
	const runtime = await Runtime.open(await openNodeSqliteStorage(path), { models: createModels(), registry }, context);
	try {
		const conversation = await runtime.root(context);
		const id = await conversation.commit(
			(tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }),
			context,
		);
		runtime.resume();
		await entered.promise;
		const admitted = runtime.commit(async (tx) => {
			blocked.resolve();
			await release.promise;
			await tx.appendEntry(conversation.id, { kind: "admitted-before-close" });
		}, context);
		await blocked.promise;
		if (!captured) throw new Error("The task invocation did not start");
		const late = captured.commit(async (tx) => {
			await tx.appendEntry(conversation.id, { kind: "late-runtime-write" });
		}, context);
		const waiting = runtime.waitForTask(id, context);
		const closing = runtime.close(context);
		const rejected = [expect(late).rejects.toThrow(/closed|ended/), expect(waiting).rejects.toThrow(/closed/)];
		release.resolve();
		await Promise.all([admitted, closing, ...rejected]);
		const reopened = await openNodeSqliteStorage(path);
		try {
			expect(
				(await reopened.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items.map(
					(entry) => entry.kind,
				),
			).toEqual(["admitted-before-close"]);
			expect((await reopened.task(id, context))?.state).toMatchObject({
				status: "pending",
				checkpoint: { phase: "hold" },
			});
		} finally {
			await reopened.close(context);
		}
	} finally {
		release.resolve();
		await runtime.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test("a cycle through waiting peers is rejected while terminal members and the acyclic chain still settle", async () => {
	const ids: TaskId[] = [],
		sentinelDone = Promise.withResolvers<void>(),
		firstWaiting = Promise.withResolvers<void>(),
		secondWaiting = Promise.withResolvers<void>();
	const Work = defineTask<number, { phase: "join" } | { phase: "finish" }, number>({
		name: "runtime-boundary-wait-chain",
		version: 1,
		initial: () => ({ phase: "join" }),
		phases: {
			async join(task, runtime, call) {
				if (task.input === 0) {
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: 0 } }), call);
					sentinelDone.resolve();
					return;
				}
				await awaitWithContext(sentinelDone.promise, call);
				if (task.input < 3) {
					const next = ids[task.input + 1],
						sentinel = ids[0];
					if (next === undefined || sentinel === undefined) throw new Error("The peer tasks were not admitted");
					await runtime.commit(
						() => ({ status: "waiting", on: [next, sentinel], policy: "allSettled", checkpoint: { phase: "finish" } }),
						call,
					);
					(task.input === 1 ? firstWaiting : secondWaiting).resolve();
					return;
				}
				await awaitWithContext(Promise.all([firstWaiting.promise, secondWaiting.promise]), call);
				const first = ids[1];
				if (first === undefined) throw new Error("The first peer was not admitted");
				await expect(
					runtime.commit(
						() => ({ status: "waiting", on: [first], policy: "allSettled", checkpoint: { phase: "finish" } }),
						call,
					),
				).rejects.toThrow(/wait cycle/);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: 3 } }), call);
			},
			async finish(task, runtime, call) {
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: task.input } }),
					call,
				);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "runtime-boundary-wait-chain", tasks: [Work] });
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const conversation = await runtime.root(context);
		await conversation.commit(async (tx) => {
			for (let index = 0; index < 4; index++)
				ids.push(await tx.createTask(Work, index, { ownership: { kind: "conversation" } }));
		}, context);
		runtime.resume();
		for (const [index, id] of ids.entries())
			expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: index });
	} finally {
		await runtime.close(context);
	}
});

test("a completing owner waits for a faulted child's descendant cleanup before settling", async () => {
	const leafStarted = Promise.withResolvers<void>(),
		cleanupStarted = Promise.withResolvers<void>(),
		cleanup = Promise.withResolvers<void>(),
		ids = new Map<number, TaskId>();
	const Work = defineTask<number, { phase: "run" }, null>({
		name: "runtime-boundary-fault-tree",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(task, runtime, call) {
				ids.set(task.input, task.id);
				if (task.input === 2) {
					leafStarted.resolve();
					await awaitWithContext(new Promise<void>(() => {}), call);
					return;
				}
				await runtime.commit(async (tx) => {
					await tx.createTask(Work, task.input + 1, { ownership: { kind: "task", taskId: task.id } });
				}, call);
				await awaitWithContext(leafStarted.promise, call);
				if (task.input === 1) throw new Error("Child failed with cleanup outstanding");
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), call);
			},
		},
		async abort(_task, runtime, call) {
			cleanupStarted.resolve();
			await awaitWithContext(cleanup.promise, call);
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), call);
		},
	});
	const registry = createRegistry();
	registry.install({ name: "runtime-boundary-fault-tree", tasks: [Work] });
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const conversation = await runtime.root(context);
		const parent = await conversation.commit(
			(tx) => tx.createTask(Work, 0, { ownership: { kind: "conversation" } }),
			context,
		);
		runtime.resume();
		await cleanupStarted.promise;
		await vi.waitFor(async () =>
			expect((await runtime.getTask(parent, context))?.state).toMatchObject({
				status: "completing",
				outcome: { status: "completed" },
			}),
		);
		const child = ids.get(1),
			leaf = ids.get(2);
		if (child === undefined || leaf === undefined) throw new Error("The owned task tree did not start");
		expect((await runtime.getTask(child, context))?.state).toMatchObject({
			status: "completing",
			outcome: { status: "faulted" },
		});
		cleanup.resolve();
		expect((await runtime.waitForTask(parent, context)).state.outcome).toEqual({ status: "completed", result: null });
		expect((await runtime.waitForTask(child, context)).state.outcome).toMatchObject({
			status: "faulted",
			error: { message: "Child failed with cleanup outstanding" },
		});
		expect((await runtime.waitForTask(leaf, context)).state.outcome).toEqual({ status: "aborted" });
	} finally {
		cleanup.resolve();
		await runtime.close(context);
	}
});

test("a safely replayed signal-woken tool retains its saved wake and completes after reopening", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-runtime-woken-tool-")),
		path = join(directory, "session.sqlite"),
		models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		attempts: unknown[] = [];
	const Reply = defineSignal({ name: "runtime-boundary-reply", version: 1, schema: Type.String() });
	let paused = true;
	models.setProvider(provider.provider);
	registry.install({
		name: "runtime-boundary-external",
		tools: [
			defineTool({
				name: "external",
				description: "Wait for an external reply",
				parameters: Type.Object({}),
				replay: "safe",
				async execute(_args, api, call) {
					attempts.push({ checkpoint: api.checkpoint, wake: api.wake });
					if (!api.wake) return { kind: "sleep", signals: [Reply.key("ready")], checkpoint: "external-ticket" };
					if (paused) {
						entered.resolve();
						await awaitWithContext(release.promise, call);
					}
					return { output: [{ type: "text", text: "External reply consumed" }] };
				},
			}),
		],
	});
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("external", {}, { id: "external-call" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("External work completed"),
	]);
	const options = { models, registry, settings: { compaction: { enabled: false } } };
	let runtime = await Runtime.open(await openNodeSqliteStorage(path), options, context);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		const submission = await conversation.submit({ type: "input", content: "Wait for the reply" }, context);
		let taskId: TaskId | undefined;
		await vi.waitFor(async () => {
			const tasks = await runtime.commit(
				(tx) => tx.scanTasks({ conversationId: conversation.id, kind: ToolTask.definition.name }, 10),
				context,
			);
			taskId = tasks.items.find((task) => task.state.status === "sleeping")?.id;
			expect(taskId).toBeDefined();
		});
		if (taskId === undefined) throw new Error("The external call did not park");
		expect(await runtime.signal(taskId, Reply, "ready", "reply", context)).toBe("delivered");
		await entered.promise;
		await runtime.close(context);
		paused = false;
		runtime = await Runtime.open(await openNodeSqliteStorage(path), options, context);
		const restored = await runtime.submission(submission.id, context);
		if (!restored) throw new Error("The admitted submission was lost");
		expect(await restored.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		expect(attempts).toEqual([
			{ checkpoint: undefined, wake: undefined },
			{ checkpoint: "external-ticket", wake: { reason: "signal", signal: Reply.name, key: "ready" } },
			{ checkpoint: "external-ticket", wake: { reason: "signal", signal: Reply.name, key: "ready" } },
		]);
		const resumed = await runtime.conversation(conversation.id, context);
		if (!resumed) throw new Error("The stored conversation was lost");
		expect(
			(await resumed.entries({}, 30, undefined, context)).items
				.filter(ToolResultEntry.is)
				.map((entry) => entry.model?.[0]),
		).toMatchObject([
			{
				role: "toolResult",
				toolCallId: "external-call",
				isError: false,
				content: [{ type: "text", text: "External reply consumed" }],
			},
		]);
		expect(provider.state.callCount).toBe(2);
	} finally {
		release.resolve();
		await runtime.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test("Code Mode reuses its output directory and nested result after an interrupted output write", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-runtime-code-output-")),
		path = join(directory, "session.sqlite"),
		writing = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		directories: string[] = [];
	let paused = true,
		images = 0;
	class Environment extends NodeExecutionEnv {
		override async createTempDir(prefix: string | undefined, call: Context) {
			const result = await super.createTempDir(prefix, call);
			if (result.ok) directories.push(result.value);
			return result;
		}
		override async writeFile(file: string, value: string | Uint8Array, call: Context) {
			if (paused) {
				writing.resolve();
				await awaitWithContext(release.promise, call);
			}
			return super.writeFile(file, value, call);
		}
	}
	const env = new Environment({ cwd: directory }),
		sandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() }),
		models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry();
	models.setProvider(provider.provider);
	registry.install(createCodemodeExtension({ sandbox, models: false }));
	registry.install({
		name: "runtime-boundary-image",
		tools: [
			defineTool({
				name: "imageOnly",
				description: "Return an image without a structured schema",
				parameters: Type.Object({}),
				async execute() {
					images++;
					return { output: [{ type: "image", data: "AQID", mimeType: "image/png" }] };
				},
			}),
		],
	});
	provider.setResponses([
		fauxAssistantMessage(
			[
				fauxToolCall(
					"codemode",
					{
						code: '// @options: {"max_output_tokens":20}\nconst value = await tools.imageOnly({}); text("image as text:" + value); text("payload".repeat(200)); store("saved", 7); return "completed";',
					},
					{ id: "code-output" },
				),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("Script recovered"),
	]);
	const options = { models, registry, env: () => env, settings: { compaction: { enabled: false } } };
	let runtime = await Runtime.open(await openNodeSqliteStorage(path), options, context);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		const receipt = await conversation.submit({ type: "input", content: "Save the complete script output" }, context);
		await writing.promise;
		expect(await runtime.snapshot(CodemodeStoreDoc, conversation.id, context)).toEqual({ values: {} });
		await runtime.close(context);
		paused = false;
		runtime = await Runtime.open(await openNodeSqliteStorage(path), options, context);
		const restored = await runtime.submission(receipt.id, context);
		if (!restored) throw new Error("The script submission was lost");
		expect(await restored.wait(context)).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		const resumed = await runtime.conversation(conversation.id, context);
		if (!resumed) throw new Error("The script conversation was lost");
		const result = (await resumed.entries({}, 30, undefined, context)).items
			.filter(ToolResultEntry.is)
			.find((entry) => entry.model?.[0]?.role === "toolResult" && entry.model[0].toolCallId === "code-output")
			?.model?.[0];
		if (result?.role !== "toolResult") throw new Error("The script result was not published");
		expect(result.isError).toBe(false);
		expect(directories).toHaveLength(1);
		const saved = await readFile(join(directories[0]!, "output.txt"), "utf8");
		expect(saved).toContain("image as text:\n");
		expect(saved).toContain("payload".repeat(200));
		expect(saved).toContain("completed");
		expect(images).toBe(1);
		expect(provider.state.callCount).toBe(2);
		expect(await runtime.snapshot(CodemodeStoreDoc, conversation.id, context)).toEqual({ values: { saved: 7 } });
	} finally {
		release.resolve();
		await runtime.close(context);
		await sandbox.close();
		await env.cleanup(context);
		for (const output of directories) await rm(output, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});
