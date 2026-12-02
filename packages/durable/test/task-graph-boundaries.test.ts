import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, withAbortSignal, type Context } from "@ark/core/context";
import type { WatchCall, WatchEnd } from "@ark/core/watch";
import { expect, test, vi } from "vitest";
import {
	createRegistry,
	defineExtension,
	defineTask,
	Runtime,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	type TaskGraph,
	type TaskId,
	type TaskRecord,
	type TaskState,
	type Storage,
} from "../src/index.ts";
import { idFromNumber } from "../src/identifiers.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { SessionImpl } from "../src/session/session.ts";
import { TaskGraphView } from "../src/tasks/task-graph.ts";

const definition = defineTask<null, { phase: "run" }, null>({
	name: "graph-job",
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: {
		async run() {
			throw new Error("Graph inspection must not schedule this task");
		},
	},
	async abort() {},
});
const extension = defineExtension({ name: "graph-jobs", tasks: [definition] });

test("a graph observation preserves the cancellation reason when its context exposes a changing signal getter", async () => {
	const controller = new AbortController();
	const reason = new Error("Observation caller left");
	class Session extends SessionImpl {
		override async readOnLine<Value>(job: (storage: Storage) => Promise<Value>): Promise<Value> {
			const value = await super.readOnLine(job);
			controller.abort(reason);
			return value;
		}
	}
	const session = new Session(new MemoryStorage());
	const graph = new TaskGraphView(session, { blocked: () => undefined, subscribeBlocked: () => () => {} });
	let reads = 0;
	const invocation: Context = {
		get abortSignal() {
			return ++reads <= 2 ? controller.signal : undefined;
		},
		telemetry: context.telemetry,
		value: context.value.bind(context),
		toString: () => context.toString(),
	};
	try {
		await expect(graph.observe({ advance() {}, end() {} }, invocation)).rejects.toBe(reason);
		expect(reads).toBe(2);
	} finally {
		await session.close(context);
	}
});

test.each(["watch", "observe"] as const)(
	"a graph %s cancelled immediately after attachment is discarded before return",
	async (method) => {
		const controller = new AbortController(),
			reason = new Error("Graph caller left during attachment");
		class Session extends SessionImpl {
			cancelRead = false;
			override async readOnLine<Value>(job: (storage: Storage) => Promise<Value>): Promise<Value> {
				const result = await super.readOnLine(job);
				if (this.cancelRead) {
					this.cancelRead = false;
					controller.abort(reason);
				}
				return result;
			}
		}
		const session = new Session(new MemoryStorage()),
			graph = new TaskGraphView(session, { blocked: () => undefined, subscribeBlocked: () => () => {} }),
			listener = { advance: vi.fn(), end: vi.fn() };
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			session.cancelRead = true;
			const invocation = withAbortSignal(controller.signal, context);
			await expect(method === "watch" ? graph.watch(invocation) : graph.observe(listener, invocation)).rejects.toBe(
				reason,
			);
			const task = await session.commit(
				(tx) =>
					tx.createTask(definition, null, { conversationId: conversation.id, ownership: { kind: "conversation" } }),
				context,
			);
			expect(listener.advance).not.toHaveBeenCalled();
			expect(listener.end).not.toHaveBeenCalled();
			const current = await graph.watch(context);
			try {
				expect(current.value.tasks[String(task)]).toMatchObject({ kind: "graph-job", state: { status: "pending" } });
			} finally {
				await current.stop();
			}
		} finally {
			await session.close(context);
		}
	},
);

async function fixture() {
	const registry = createRegistry(),
		storage = new MemoryStorage(),
		reports: unknown[] = [];
	const runtime = await Runtime.open(
		storage,
		{ models: createModels(), registry, onReport: ({ error }) => reports.push(error) },
		context,
	);
	if (!(runtime instanceof SessionImpl)) throw new Error("Runtime must expose its session implementation");
	const root = await runtime.root(context);
	const create = () =>
		root.commit((tx) => tx.createTask(definition, null, { ownership: { kind: "conversation" } }), context);
	return { runtime, storage, registry, reports, root, create };
}

test("recovered graphs retain waiting, sleeping and completing work while returning interrupted work to pending", async () => {
	const storage = new MemoryStorage();
	const states: TaskState<{ phase: "run" }, null>[] = [
		{ status: "pending", checkpoint: { phase: "run" } },
		{ status: "running", checkpoint: { phase: "run" } },
		{ status: "waiting", checkpoint: { phase: "run" }, policy: "allSettled", on: [] },
		{ status: "sleeping", checkpoint: { phase: "run" }, until: Date.now() + 60000 },
		{ status: "completing", outcome: { status: "completed", result: null } },
		{ status: "terminal", outcome: { status: "completed", result: null } },
		{ status: "pending", checkpoint: { phase: "run" } },
	];
	const records = states.map((state, index): TaskRecord<null, { phase: "run" }, null> => {
		const base = {
			id: idFromNumber<TaskId<null>>(index + 2),
			kind: definition.definition.name,
			version: 1,
			input: null,
			conversationId: ROOT_CONVERSATION_ID,
			background: index === 3,
			abortRequested: false,
			...(index === 6 ? { owner: idFromNumber<TaskId>(6) } : {}),
		};
		return state.status === "completing" || state.status === "terminal" ? { ...base, state } : { ...base, state };
	});
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
			...records.map((value) => ({ type: "task" as const, value })),
		],
		context,
	);
	const runtime = await Runtime.open(storage, { registry: createRegistry(), models: createModels() }, context);
	try {
		const graph = await runtime.watchTaskGraph(context);
		try {
			expect(Object.keys(graph.value.tasks)).toEqual(["2", "3", "4", "5", "6", "8"]);
			expect(Object.values(graph.value.tasks).map((task) => task.state.status)).toEqual([
				"pending",
				"pending",
				"waiting",
				"sleeping",
				"completing",
				"pending",
			]);
			expect(graph.value.tasks["4"]?.state).toEqual({ status: "waiting", phase: "run", policy: "allSettled", on: [] });
			expect(graph.value.tasks["6"]?.state).toEqual({ status: "completing", outcome: "completed" });
			expect(graph.value.tasks["5"]?.background).toBe(true);
		} finally {
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("graphs update blocked reasons when a task definition is installed and removed", async () => {
	const { runtime, create, registry } = await fixture();
	try {
		const id = await create(),
			graph = await runtime.watchTaskGraph(context);
		graph.start(async () => {});
		try {
			expect(graph.value.tasks[String(id)]?.blocked).toBe("missing_task");
			registry.install(extension);
			await vi.waitFor(() => expect(graph.value.tasks[String(id)]?.blocked).toBeUndefined());
			registry.uninstall(extension);
			await vi.waitFor(() => expect(graph.value.tasks[String(id)]?.blocked).toBe("missing_task"));
			expect((await runtime.inspect(context)).scheduling).toBe("paused");
		} finally {
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a failed listener during a blocked-state refresh is reported while other graph consumers recover", async () => {
	const { runtime, create, registry, reports } = await fixture();
	const failure = new Error("Blocked-state listener failed"),
		ends: WatchEnd[] = [];
	try {
		const id = await create(),
			graph = await runtime.watchTaskGraph(context);
		graph.start(async () => {});
		const observation = await runtime.observeTaskGraph(
			{
				advance() {
					throw failure;
				},
				end: (end) => {
					ends.push(end);
				},
			},
			context,
		);
		try {
			expect(graph.value.tasks[String(id)]?.blocked).toBe("missing_task");
			registry.install(extension);
			await vi.waitFor(() => expect(graph.value.tasks[String(id)]?.blocked).toBeUndefined());
			await vi.waitFor(() => expect(reports).toEqual([failure]));
			expect(ends).toEqual([{ kind: "listener_error", error: failure }]);
			registry.uninstall(extension);
			await vi.waitFor(() => expect(graph.value.tasks[String(id)]?.blocked).toBe("missing_task"));
			expect(reports).toEqual([failure]);
		} finally {
			observation.detach();
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a graph listener that throws during closure cannot prevent other watchers from closing", async () => {
	const { runtime, reports } = await fixture();
	const failure = new Error("Close listener failed"),
		delivered: WatchEnd[] = [];
	try {
		await runtime.observeTaskGraph(
			{
				advance() {},
				end() {
					throw failure;
				},
			},
			context,
		);
		await runtime.observeTaskGraph(
			{
				advance() {},
				end: (end) => {
					delivered.push(end);
				},
			},
			context,
		);
		const watch = await runtime.watchTaskGraph(context);
		await runtime.close(context);
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(delivered).toMatchObject([{ kind: "failed", error: { message: "session closed" } }]);
		expect(reports).toEqual([failure]);
	} finally {
		await runtime.close(context);
	}
});

test("live graph updates retain ownership, omit unchanged tasks and remove terminal tasks", async () => {
	const { runtime, root, create } = await fixture();
	const frames: WatchCall<TaskGraph>[] = [];
	try {
		const graph = await runtime.watchTaskGraph(context);
		graph.start(async () => {});
		const observation = await runtime.observeTaskGraph(
			{
				advance: (frame) => {
					frames.push(frame);
				},
				end() {},
			},
			context,
		);
		try {
			const id = await create();
			await runtime.commit(async (tx) => {
				await tx.createConversation({ ownership: { kind: "task", taskId: id } });
				await tx.createConversation({ ownership: { kind: "task", taskId: id } });
				await tx.createTask(definition, null, { conversationId: root.id, ownership: { kind: "task", taskId: id } });
			}, context);
			const node = graph.value.tasks[String(id)];
			expect(node?.conversations).toHaveLength(2);
			expect(node?.conversations).toEqual([...node!.conversations].sort((a, b) => a - b));
			expect(Object.values(graph.value.tasks).filter((task) => task.owner === id)).toHaveLength(1);
			const previous = frames.length;
			await runtime.commitWith(async (tx) => {
				const task = await tx.task(id);
				if (!task) throw new Error("Missing task");
				tx.setTask(task);
			}, context);
			expect(frames).toHaveLength(previous);
			await runtime.commitWith(async (tx) => {
				const task = await tx.task(id);
				if (!task) throw new Error("Missing task");
				tx.setTask({ ...task, state: { status: "running", checkpoint: { phase: "run" } } });
			}, context);
			await vi.waitFor(() => expect(graph.value.tasks[String(id)]?.state).toEqual({ status: "running", phase: "run" }));
			await runtime.commitWith(async (tx) => {
				const task = await tx.task(id);
				if (!task) throw new Error("Missing task");
				const { memos: _memos, ...record } = task;
				tx.setTask({ ...record, state: { status: "terminal", outcome: { status: "completed", result: null } } });
			}, context);
			await vi.waitFor(() => expect(graph.value.tasks[String(id)]).toBeUndefined());
			expect(frames).toHaveLength(previous + 2);
		} finally {
			observation.detach();
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("creating a conversation while ending its owner rejects the entire commit", async () => {
	const { runtime, storage, create } = await fixture();
	try {
		const owner = await create(),
			graph = await runtime.watchTaskGraph(context);
		try {
			expect(graph.value.tasks[String(owner)]).toBeDefined();
			await expect(
				runtime.commitWith(async (tx) => {
					const record = await tx.task(owner);
					if (record === undefined) throw new Error("Missing owner task");
					await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
					const { memos: _memos, ...task } = record;
					tx.setTask({ ...task, state: { status: "terminal", outcome: { status: "completed", result: null } } });
				}, context),
			).rejects.toThrow(`Conversation owner task ${owner} is terminal`);
			expect(graph.value.tasks[String(owner)]?.state).toEqual({ status: "pending", phase: "run" });
			expect((await storage.task(owner, context))?.state.status).toBe("pending");
			expect((await storage.scanConversations({ ownerTaskId: owner }, 10, undefined, context)).items).toEqual([]);
		} finally {
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test.each(["throws", "rejects"])(
	"a graph observer that %s is detached while other observers keep receiving state",
	async (mode) => {
		const { runtime, create, reports } = await fixture();
		const ends: WatchEnd[] = [],
			failure = new Error("Graph listener failed");
		try {
			const observer = await runtime.observeTaskGraph(
				{
					advance() {
						if (mode === "throws") throw failure;
						return Promise.reject(failure);
					},
					end: (end) => {
						ends.push(end);
					},
				},
				context,
			);
			const graph = await runtime.watchTaskGraph(context);
			graph.start(async () => {});
			try {
				await create();
				await vi.waitFor(() => expect(ends).toHaveLength(1));
				expect(ends[0]).toEqual({ kind: "listener_error", error: failure });
				await create();
				await vi.waitFor(() => expect(Object.keys(graph.value.tasks)).toHaveLength(2));
				expect(ends).toHaveLength(1);
				expect(reports).toEqual([failure]);
			} finally {
				observer.detach();
				await graph.stop();
			}
		} finally {
			await runtime.close(context);
		}
	},
);

test("detached observations freeze their initial snapshot and new watches see later commits", async () => {
	const { runtime, create } = await fixture();
	const calls: WatchCall<TaskGraph>[] = [];
	try {
		const observation = await runtime.observeTaskGraph(
			{
				advance: (frame) => {
					calls.push(frame);
				},
				end() {},
			},
			context,
		);
		observation.detach();
		observation.detach();
		await create();
		expect(observation.value).toEqual({ tasks: {} });
		expect(calls).toEqual([]);
		const graph = await runtime.watchTaskGraph(context);
		expect(Object.keys(graph.value.tasks)).toHaveLength(1);
		await graph.stop();
	} finally {
		await runtime.close(context);
	}
});

test("graph attachments honor cancellation and distinguish observation close from watch end", async () => {
	const { runtime } = await fixture();
	const reason = new Error("Caller cancelled"),
		ends: WatchEnd[] = [];
	try {
		await expect(runtime.watchTaskGraph(withAbortSignal(AbortSignal.abort(reason), context))).rejects.toBe(reason);
		await expect(
			runtime.observeTaskGraph({ advance() {}, end() {} }, withAbortSignal(AbortSignal.abort(reason), context)),
		).rejects.toBe(reason);
		await runtime.observeTaskGraph(
			{
				advance() {},
				end: (end) => {
					ends.push(end);
				},
			},
			context,
		);
		const watch = await runtime.watchTaskGraph(context);
		await runtime.close(context);
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(ends).toMatchObject([{ kind: "failed", error: { message: "session closed" } }]);
		await expect(runtime.watchTaskGraph(context)).rejects.toThrow(/closed/);
	} finally {
		await runtime.close(context);
	}
});

test("ending a conversation's owner in its creation commit publishes neither change", async () => {
	const { runtime, create } = await fixture();
	try {
		const owner = await create();
		const graph = await runtime.watchTaskGraph(context);
		graph.start(async () => {});
		try {
			let created: Parameters<typeof runtime.conversation>[0] | undefined;
			await expect(
				runtime.commitWith(async (tx) => {
					const record = await tx.task(owner);
					if (!record) throw new Error("Task was not persisted");
					created = (await tx.createConversation({ ownership: { kind: "task", taskId: owner } })).id;
					const { memos: _memos, ...settled } = record;
					tx.setTask({ ...settled, state: { status: "terminal", outcome: { status: "completed", result: null } } });
				}, context),
			).rejects.toThrow("is terminal");
			expect(graph.value.tasks[String(owner)]?.state).toEqual({ status: "pending", phase: "run" });
			expect(graph.value.tasks[String(owner)]?.conversations).toEqual([]);
			if (created === undefined) throw new Error("The transaction must have staged its conversation");
			expect(await runtime.conversation(created, context)).toBeUndefined();
		} finally {
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a fresh graph sorts existing task-owned conversations and omits ended tasks", async () => {
	const { runtime, root, create } = await fixture();
	try {
		const owner = await create();
		const branches = await root.commit(
			async (tx) => [
				(await tx.createConversation({ ownership: { kind: "task", taskId: owner } })).id,
				(await tx.createConversation({ ownership: { kind: "task", taskId: owner } })).id,
			],
			context,
		);
		const graph = await runtime.watchTaskGraph(context);
		graph.start(async () => {});
		try {
			expect(graph.value.tasks[String(owner)]?.conversations).toEqual(branches);
			await runtime.commitWith(async (tx) => {
				const record = await tx.task(owner);
				if (!record) throw new Error("Task was not persisted");
				const { memos: _memos, ...settled } = record;
				tx.setTask({ ...settled, state: { status: "terminal", outcome: { status: "completed", result: null } } });
			}, context);
			await expect(
				root.commit((tx) => tx.createConversation({ ownership: { kind: "task", taskId: owner } }), context),
			).rejects.toThrow("is terminal");
			expect(graph.value.tasks).toEqual({});
		} finally {
			await graph.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a failing asynchronous graph watcher is reported without stopping task publication", async () => {
	const { runtime, create, reports } = await fixture();
	const failure = new Error("Graph consumer disconnected");
	try {
		const failed = await runtime.watchTaskGraph(context),
			retained = await runtime.watchTaskGraph(context);
		failed.start(async () => {
			throw failure;
		});
		retained.start(async () => {});
		try {
			await create();
			expect(await failed.closed).toEqual({ kind: "listener_error", error: failure });
			await create();
			expect(Object.keys(retained.value.tasks)).toHaveLength(2);
			expect(reports).toEqual([failure]);
		} finally {
			await failed.stop();
			await retained.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test.each(["watch", "observe"] as const)(
	"closing the session while a graph %s builds rejects attachment without delivering a frame",
	async (method) => {
		const entered = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		class Storage extends MemoryStorage {
			paused = false;
			override async scanTasks(...args: Parameters<MemoryStorage["scanTasks"]>) {
				if (!this.paused) {
					this.paused = true;
					entered.resolve();
					await release.promise;
				}
				return super.scanTasks(...args);
			}
		}
		const session = new SessionImpl(new Storage());
		const graph = new TaskGraphView(session, { blocked: () => undefined, subscribeBlocked: () => () => {} });
		const listener = { advance: vi.fn(), end: vi.fn() };
		const attachment = method === "watch" ? graph.watch(context) : graph.observe(listener, context);
		const rejected = expect(attachment).rejects.toThrow(/closed/);
		try {
			await entered.promise;
			const closing = session.close(context);
			release.resolve();
			await rejected;
			await closing;
			expect(listener.advance).not.toHaveBeenCalled();
			expect(listener.end).not.toHaveBeenCalled();
			expect(await session.closed).toEqual({ kind: "closed" });
		} finally {
			release.resolve();
			await session.close(context);
		}
	},
);

test("one graph frame contains a newly created owner and all conversations from the same commit", async () => {
	const { runtime, root, reports } = await fixture();
	const frames: WatchCall<TaskGraph>[] = [];
	try {
		const observation = await runtime.observeTaskGraph({ advance: (frame) => frames.push(frame), end() {} }, context);
		try {
			const { owner, conversations } = await root.commit(async (tx) => {
				const owner = await tx.createTask(definition, null, { ownership: { kind: "conversation" } });
				const first = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
				const second = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
				return { owner, conversations: [first.id, second.id] };
			}, context);
			expect(frames).toHaveLength(1);
			expect(frames[0]).toMatchObject({
				kind: "value",
				value: {
					tasks: {
						[String(owner)]: {
							id: owner,
							conversationId: root.id,
							state: { status: "pending", phase: "run" },
							conversations,
						},
					},
				},
			});
			expect(observation.value.tasks).toEqual({});
			expect((await runtime.inspect(context)).scheduling).toBe("paused");
			expect(reports).toEqual([]);
		} finally {
			observation.detach();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a task created and settled in one commit never appears in a live graph", async () => {
	const { runtime, root, reports } = await fixture();
	const frames: WatchCall<TaskGraph>[] = [];
	try {
		const observation = await runtime.observeTaskGraph({ advance: (frame) => frames.push(frame), end() {} }, context);
		try {
			const id = await runtime.commitWith(async (tx) => {
				const id = await tx.createTask(definition, null, {
					conversationId: root.id,
					ownership: { kind: "conversation" },
				});
				const record = tx.stagedTasks().find((task) => task.id === id);
				if (!record) throw new Error("Created task is missing");
				const { memos: _memos, ...settled } = record;
				tx.setTask({ ...settled, state: { status: "terminal", outcome: { status: "completed", result: null } } });
				return id;
			}, context);
			expect((await runtime.getTask(id, context))?.state).toEqual({
				status: "terminal",
				outcome: { status: "completed", result: null },
			});
			expect(frames).toEqual([]);
			expect(observation.value.tasks).toEqual({});
			expect(reports).toEqual([]);
		} finally {
			observation.detach();
		}
	} finally {
		await runtime.close(context);
	}
});

test.each(["commit", "registry", "close"] as const)(
	"a failing host report cannot interrupt graph consumers during %s",
	async (stage) => {
		const listenerFailure = new Error("Graph listener failed"),
			reportFailure = new Error("Host diagnostic failed"),
			reports: unknown[] = [];
		class Session extends SessionImpl {
			override report(error: unknown): void {
				reports.push(error);
				if (reports.length === 1) throw reportFailure;
			}
		}
		const session = new Session(new MemoryStorage()),
			registry = createRegistry();
		const graph = new TaskGraphView(session, {
			blocked: () => (registry.snapshot().task(definition.definition.name) ? undefined : "missing_task"),
			subscribeBlocked: (listener) => registry.subscribe(listener),
		});
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			const create = () =>
				session.commit(
					(tx) =>
						tx.createTask(definition, null, { conversationId: conversation.id, ownership: { kind: "conversation" } }),
					context,
				);
			const existing = stage === "registry" ? await create() : undefined;
			const observation = await graph.observe(
				{
					advance() {
						if (stage !== "close") throw listenerFailure;
					},
					end() {
						if (stage === "close") throw listenerFailure;
					},
				},
				context,
			);
			const watch = await graph.watch(context);
			watch.start(async () => {});
			try {
				if (stage === "close") {
					await session.close(context);
					expect(await watch.closed).toEqual({ kind: "ended" });
				} else if (stage === "registry") {
					expect(watch.value.tasks[String(existing)]?.blocked).toBe("missing_task");
					registry.install(extension);
					await vi.waitFor(() => expect(watch.value.tasks[String(existing)]?.blocked).toBeUndefined());
				} else {
					const id = await create();
					await vi.waitFor(() => expect(watch.value.tasks[String(id)]?.state.status).toBe("pending"));
				}
				expect(reports).toEqual([listenerFailure, reportFailure]);
			} finally {
				observation.detach();
				await watch.stop();
			}
		} finally {
			await session.close(context);
		}
	},
);
