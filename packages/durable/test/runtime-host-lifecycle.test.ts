import { createModels, fauxAssistantMessage, fauxProvider, registerSessionResourceCleanup } from "@ark/ai";
import { awaitWithContext, BACKGROUND_CONTEXT as context, withAbortSignal } from "@ark/core/context";
import { expect, test } from "vitest";
import { SCHEDULER_INDEX_SIZES } from "../src/runtime.ts";
import {
	AssistantEntry,
	AgentDoc,
	createRegistry,
	defineExtension,
	defineTask,
	Runtime,
	MemoryStorage,
	ProviderDoc,
	type Report,
	type ConversationHandle,
	type ConversationId,
	type ConversationInit,
	type EntryId,
	type Submission,
	type SubmissionId,
} from "../src/index.ts";

test("creation reads the initializer again before invoking it for each creation path", async () => {
	let reads = 0;
	const options = (name: string) => ({
		ownership: { kind: "ownerless" as const },
		get init(): ConversationInit {
			const selected = ++reads;
			return async (tx, id) => {
				await tx.appendEntry(id, { kind: "initializer", data: { name, selected } });
			};
		},
	});
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	try {
		const root = await runtime.root(context, options("root"));
		const at = (await root.entries({}, 1, undefined, context)).items[0];
		if (!at) throw new Error("The initializer did not append its entry");
		const independent = await runtime.createConversation(options("independent"), context);
		const fork = await root.fork(at.id, options("fork"), context);
		const selected = await Promise.all(
			[root, independent, fork].map(
				async (conversation) => (await conversation.entries({}, 1, undefined, context)).items[0]?.data,
			),
		);
		expect({ reads, selected }).toEqual({
			reads: 6,
			selected: [
				{ name: "root", selected: 2 },
				{ name: "independent", selected: 4 },
				{ name: "fork", selected: 6 },
			],
		});
	} finally {
		await runtime.close(context);
	}
});

test("conversation creation orders built-ins, host hooks and overrides, and rolls back a failed init", async () => {
	const storage = new MemoryStorage(),
		events: string[] = [];
	const runtime = await Runtime.open(
		storage,
		{
			models: createModels(),
			registry: createRegistry(),
			conversationCreated: async (tx, record) => {
				const agent = await tx.doc(AgentDoc, record.id);
				events.push(`${record.parent ? "fork" : "new"}:${agent.cwd ?? "unset"}`);
			},
		},
		context,
	);
	try {
		const root = await runtime.root(context, {
			agent: { cwd: "/main" },
			init: async (tx, id) => {
				events.push(`init:${(await tx.doc(AgentDoc, id)).cwd}`);
				await tx.appendEntry(id, { kind: "created", data: "root" });
			},
		});
		const view = await root.watch(context);
		expect(Object.keys(view.value.docs).sort()).toEqual([
			"ark.agent",
			"ark.inbox",
			"ark.live",
			"ark.provider",
			"ark.usage",
		]);
		await view.stop();
		const at = (await root.entries({}, 1, undefined, context)).items[0];
		if (!at) throw new Error("The creating commit did not save its entry");
		const fork = await root.fork(
			at.id,
			{
				ownership: { kind: "ownerless" },
				agent: { cwd: "/branch" },
				init: async (tx, id) => {
					events.push(`init:${(await tx.doc(AgentDoc, id)).cwd}`);
				},
			},
			context,
		);
		expect(events).toEqual(["new:unset", "init:/main", "fork:/main", "init:/branch"]);
		expect((await root.agent(context)).cwd).toBe("/main");
		expect((await fork.agent(context)).cwd).toBe("/branch");
		const original = await runtime.snapshot(ProviderDoc, root.id, context),
			forked = await runtime.snapshot(ProviderDoc, fork.id, context);
		expect(original?.sessionId).toEqual(expect.any(String));
		expect(forked?.sessionId).toEqual(expect.any(String));
		expect(forked?.sessionId).not.toBe(original?.sessionId);
		const again = await runtime.root(context, {
			agent: { cwd: "/ignored" },
			init: () => {
				throw new Error("An existing root must not rerun init");
			},
		});
		expect(again.id).toBe(root.id);
		expect((await again.agent(context)).cwd).toBe("/main");
		let failed: ConversationId | undefined, rolledBack: EntryId | undefined;
		const failure = new Error("Initialization failed");
		await expect(
			runtime.createConversation(
				{
					ownership: { kind: "ownerless" },
					init: async (tx, id) => {
						failed = id;
						rolledBack = (await tx.appendEntry(id, { kind: "created", data: "rolled back" })).id;
						throw failure;
					},
				},
				context,
			),
		).rejects.toBe(failure);
		if (failed === undefined || rolledBack === undefined) throw new Error("The failing initializer was not reached");
		expect(await runtime.conversation(failed, context)).toBeUndefined();
		expect(await storage.entry(rolledBack, context)).toBeUndefined();
	} finally {
		await runtime.close(context);
	}
});

test("the model factory is lazy and a replacement catalog serves the next turn without reopening", async () => {
	const providers = [fauxProvider(), fauxProvider()];
	const catalogs = providers.map((provider) => {
		const models = createModels();
		models.setProvider(provider.provider);
		return models;
	});
	let selected = 0,
		reads = 0;
	providers[0]!.setResponses([fauxAssistantMessage("First catalog")]);
	providers[1]!.setResponses([fauxAssistantMessage("Replacement catalog")]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models: () => {
				reads++;
				return catalogs[selected]!;
			},
			registry: createRegistry(),
			settings: { compaction: { enabled: false } },
		},
		context,
	);
	try {
		expect(reads).toBe(0);
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		for (selected = 0; selected < 2; selected++) {
			const submission = await conversation.submit({ type: "input", content: "Answer" }, context);
			expect(await submission.wait(context)).toMatchObject({ status: "done" });
		}
		await runtime.waitForIdle(context);
		const answers = (await conversation.entries({ order: "ascending" }, 30, undefined, context)).items.filter(
			AssistantEntry.is,
		);
		expect(answers.map((entry) => entry.model?.[0]?.content)).toEqual([
			[{ type: "text", text: "First catalog" }],
			[{ type: "text", text: "Replacement catalog" }],
		]);
		expect(providers.map((provider) => provider.state.callCount)).toEqual([1, 1]);
		expect(reads).toBeGreaterThan(0);
	} finally {
		await runtime.close(context);
	}
});

test("task conversation handles submit, settle and abort within their invocation and expire together", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		storage = new MemoryStorage(),
		invocationEnded = Promise.withResolvers<void>();
	models.setProvider(provider.provider);
	provider.setResponses([fauxAssistantMessage("Handled")]);
	let target: ConversationId | undefined, handle: ConversationHandle | undefined, submission: Submission | undefined;
	const Task = defineTask<null, { phase: "run" }, null>({
		name: "host.conversation-handle",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async (_record, api, ctx) => {
				api.signal.addEventListener("abort", () => invocationEnded.resolve(), { once: true });
				if (target === undefined) throw new Error("Target was not configured");
				handle = await api.conversation(target, ctx);
				if (!handle) throw new Error("Target handle was not returned");
				submission = await handle.submit({ type: "input", content: "Answer" }, ctx);
				expect((await submission.status(ctx)).conversationId).toBe(target);
				expect(await submission.wait(ctx)).toMatchObject({ status: "done" });
				expect(await submission.abort(ctx)).toBe("settled");
				await handle.waitForIdle(ctx);
				await handle.abort(ctx);
				await api.commit(
					(tx) =>
						handle!
							.admit(tx, { type: "write", entry: { kind: "handled", data: null } })
							.then(() => ({ status: "terminal", outcome: { status: "completed", result: null } })),
					ctx,
				);
			},
		},
		abort: (_record, api, ctx) => api.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "host-handles", tasks: [Task] }));
	const runtime = await Runtime.open(
		storage,
		{ models, registry, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const owner = await runtime.root(context),
			other = await runtime.createConversation(
				{ ownership: { kind: "ownerless" }, agent: { model: { provider: "faux", modelId: "faux-1" } } },
				context,
			);
		target = other.id;
		const task = await owner.commit(
			(tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }),
			context,
		);
		runtime.resume();
		expect((await runtime.waitForTask(task, context)).state.outcome).toEqual({ status: "completed", result: null });
		await runtime.waitForIdle(context);
		await invocationEnded.promise;
		if (!handle || !submission) throw new Error("Invocation did not produce its handles");
		const endedHandle = handle,
			endedSubmission = submission;
		for (const read of [
			() => endedHandle.submit({ type: "input", content: "Late" }, context),
			() => endedHandle.abort(context),
			() => endedHandle.waitForIdle(context),
			() => endedSubmission.status(context),
			() => endedSubmission.wait(context),
			() => endedSubmission.abort(context),
		])
			await expect(read()).rejects.toThrow(/ended|expired|no longer|inactive/);
		expect((await other.entries({}, 20, undefined, context)).items[0]).toMatchObject({ kind: "handled", data: null });
		expect(provider.state.callCount).toBe(1);
	} finally {
		await runtime.close(context);
	}
});

test("a registry without built-in tasks fails before storage ownership transfers", async () => {
	class Storage extends MemoryStorage {
		closes = 0;
		override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
			this.closes++;
			await super.close(ctx);
		}
	}
	const storage = new Storage(),
		registry = createRegistry(),
		base = registry.snapshot();
	await expect(
		Runtime.open(
			storage,
			{
				models: createModels(),
				registry: { snapshot: () => ({ ...base, tasks: () => [], task: () => undefined }), subscribe: () => () => {} },
			},
			context,
		),
	).rejects.toThrow("Registry lacks built-in tasks");
	expect(storage.closes).toBe(0);
	const runtime = await Runtime.open(storage, { models: createModels(), registry }, context);
	await runtime.root(context);
	await runtime.close(context);
	expect(storage.closes).toBe(1);
});

for (const { title, closeFails } of [
	{
		title: "a task scan failure during opening closes the acquired backend and retains the original error",
		closeFails: false,
	},
	{ title: "an opening failure retains its original error after backend close also fails", closeFails: true },
])
	test(title, async () => {
		const failure = new Error("Task scan failed");
		class Storage extends MemoryStorage {
			backendClosed = false;
			override async scanTasks(
				..._args: Parameters<MemoryStorage["scanTasks"]>
			): ReturnType<MemoryStorage["scanTasks"]> {
				throw failure;
			}
			override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
				this.backendClosed = true;
				await super.close(ctx);
				if (closeFails) throw new Error("Backend close failed");
			}
		}
		const storage = new Storage();
		await expect(Runtime.open(storage, { models: createModels(), registry: createRegistry() }, context)).rejects.toBe(
			failure,
		);
		expect(storage.backendClosed).toBe(true);
	});

test.each(["subscribe", "unsubscribe"] as const)(
	"a registry %s failure releases storage without replacing the original error",
	async (stage) => {
		const failure = new Error("Registry listener failed"),
			registry = createRegistry(),
			reports: Report[] = [];
		class Storage extends MemoryStorage {
			closes = 0;
			override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
				this.closes++;
				await super.close(ctx);
			}
		}
		const storage = new Storage();
		const opened = Runtime.open(
			storage,
			{
				models: createModels(),
				registry: {
					snapshot: () => registry.snapshot(),
					subscribe(listener) {
						if (stage === "subscribe") throw failure;
						const detach = registry.subscribe(listener);
						return () => {
							detach();
							throw failure;
						};
					},
				},
				onReport: (report) => reports.push(report),
			},
			context,
		);
		if (stage === "subscribe") {
			await expect(opened).rejects.toBe(failure);
		} else {
			const runtime = await opened;
			try {
				await runtime.root(context);
				await runtime.close(context);
				await runtime.close(context);
				expect(await runtime.closed).toEqual({ kind: "closed" });
				expect(reports).toEqual([{ kind: "host_error", callback: "registry", error: failure }]);
			} finally {
				await runtime.close(context);
			}
		}
		expect(storage.closes).toBe(1);
	},
);

test("provider cleanup failure is reported without preventing backend closure", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		reports: Report[] = [];
	models.setProvider(provider.provider);
	const sessions: string[] = [];
	provider.setResponses([
		(_request, options) => {
			if (options?.sessionId) sessions.push(options.sessionId);
			return fauxAssistantMessage("Finished");
		},
	]);
	const cleanup = registerSessionResourceCleanup((id) => {
		if (id && sessions.includes(id)) throw new Error("Transport cleanup failed");
	});
	const storage = new MemoryStorage();
	const runtime = await Runtime.open(
		storage,
		{ models, registry: createRegistry(), onReport: (report) => reports.push(report) },
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		expect(
			await (await conversation.submit({ type: "input", content: "Answer" }, context)).wait(context),
		).toMatchObject({ status: "done" });
		await runtime.close(context);
		expect(await runtime.closed).toEqual({ kind: "closed" });
		expect(sessions).toHaveLength(1);
		expect(reports).toMatchObject([
			{ kind: "host_error", callback: "models", error: { errors: [{ message: "Transport cleanup failed" }] } },
		]);
	} finally {
		cleanup();
		await runtime.close(context);
	}
});

test("a failing host clock is reported once and falls back to a usable clock", async () => {
	const failure = new Error("Host clock failed"),
		reports: Report[] = [];
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models: createModels(),
			registry: createRegistry(),
			now: () => {
				throw failure;
			},
			onReport: (report) => reports.push(report),
		},
		context,
	);
	try {
		const conversation = await runtime.root(context);
		for (let index = 0; index < 3; index++)
			await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "clock", data: index }), context);
		expect((await conversation.entries({}, 10, undefined, context)).items.map((entry) => entry.data)).toEqual([
			2, 1, 0,
		]);
		expect(reports).toEqual([{ kind: "host_error", callback: "now", error: failure }]);
	} finally {
		await runtime.close(context);
	}
});

test("a declined progress timer is reported while normal task pacing continues", async () => {
	const reports: Report[] = [],
		models = createModels(),
		provider = fauxProvider();
	models.setProvider(provider.provider);
	provider.setResponses([
		fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 temporarily unavailable" }),
		fauxAssistantMessage("Retried"),
	]);
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models,
			registry: createRegistry(),
			setTimer: () => undefined,
			onReport: (report) => reports.push(report),
			settings: { retry: { maxRetries: 1, baseDelayMs: 1 }, compaction: { enabled: false } },
		},
		context,
	);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		expect(
			await (await conversation.submit({ type: "input", content: "Try again" }, context)).wait(context),
		).toMatchObject({ status: "done" });
		expect(provider.state.callCount).toBe(2);
		expect(reports).toEqual(
			expect.arrayContaining([
				{
					kind: "host_error",
					callback: "setTimer",
					error: new Error("RuntimeOptions.setTimer declined a timer that paces work; using setTimeout"),
				},
			]),
		);
	} finally {
		await runtime.close(context);
	}
});

test("host abort controls distinguish queued, placed, settled and foreign submissions", async () => {
	const models = createModels(),
		provider = fauxProvider(),
		storage = new MemoryStorage();
	models.setProvider(provider.provider);
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	provider.setResponses([
		async (_request, options) => {
			entered.resolve();
			await awaitWithContext(release.promise, options?.signal ? withAbortSignal(options.signal, context) : context);
			return fauxAssistantMessage("Finished");
		},
	]);
	const runtime = await Runtime.open(storage, { models, registry: createRegistry() }, context);
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		const first = await conversation.submit({ type: "input", content: "First" }, context);
		await entered.promise;
		const queued = await conversation.submit({ type: "input", content: "Queued", whenBusy: "followUp" }, context);
		const foreign = await runtime.createConversation({ ownership: { kind: "ownerless" } }, context);
		expect((await runtime.inspect(context)).submissions.map((submission) => submission.id)).toEqual([
			first.id,
			queued.id,
		]);
		expect(await runtime.abortSubmission(queued.id, context, foreign.id)).toBe("not_found");
		expect(await runtime.abortSubmission(queued.id, context, conversation.id)).toBe("aborted");
		expect(await runtime.abortSubmission(queued.id, context)).toBe("settled");
		expect(await runtime.abortSubmission(first.id, context)).toBe("already_placed");
		expect(await runtime.abortSubmission(await storage.mintId<SubmissionId>(), context)).toBe("not_found");
		release.resolve();
		expect(await first.wait(context)).toMatchObject({ status: "done" });
		expect(await runtime.abortSubmission(first.id, context)).toBe("settled");
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});

test("host task abortion settles a sleeping task and its repeated request is terminal", async () => {
	const entered = Promise.withResolvers<void>();
	const Sleep = defineTask<null, { phase: "sleep" }, null>({
		name: "host.sleep",
		version: 1,
		initial: () => ({ phase: "sleep" }),
		phases: {
			sleep: async (_record, api, ctx) => {
				await api.sleepUntil(api.now() + 60_000, { phase: "sleep" }, ctx);
				entered.resolve();
			},
		},
		abort: (_record, api, ctx) => api.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "sleeper", tasks: [Sleep] }));
	const runtime = await Runtime.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const conversation = await runtime.root(context);
		const id = await conversation.commit(
			(tx) => tx.createTask(Sleep, null, { ownership: { kind: "conversation" } }),
			context,
		);
		runtime.resume();
		await entered.promise;
		expect(Reflect.get(runtime, SCHEDULER_INDEX_SIZES)).toMatchObject({ live: 1 });
		expect(await runtime.abortTask(id, context)).toBe("marked");
		expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted" });
		expect(await runtime.abortTask(id, context)).toBe("terminal");
		await runtime.waitForIdle(context);
		await expect
			.poll(() => {
				const sizes: unknown = Reflect.get(runtime, SCHEDULER_INDEX_SIZES);
				return typeof sizes === "object" && sizes !== null && Object.values(sizes).every((size) => size === 0);
			})
			.toBe(true);
	} finally {
		await runtime.close(context);
	}
});
