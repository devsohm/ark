import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { createRegistry, defineExtension, defineTask, Runtime, MemoryStorage, type TaskGraph } from "../src/index.ts";

const task = defineTask<null, { phase: "run" }, null>({
	name: "observed-job",
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: {
		async run() {
			throw new Error("An inspection must not schedule this job");
		},
	},
	async abort() {},
});

test.each(["commit", "registry"] as const)(
	"an unprintable graph listener error cannot interrupt another consumer during a %s update",
	async (update) => {
		const registry = createRegistry(),
			reports: unknown[] = [];
		const conversionError = new Error("Error formatting failed");
		const failure = {
			[Symbol.toPrimitive]() {
				throw conversionError;
			},
			get [Symbol.toStringTag]() {
				throw conversionError;
			},
		};
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{
				models: createModels(),
				registry,
				onReport: ({ error }) => reports.push(error),
			},
			context,
		);
		let delivered = 0;
		const seen: TaskGraph[] = [];
		try {
			const root = await runtime.root(context);
			if (update === "registry")
				await root.commit((tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
			const failed = await runtime.observeTaskGraph(
				{
					advance() {
						delivered++;
						throw failure;
					},
					end() {},
				},
				context,
			);
			const healthy = await runtime.observeTaskGraph(
				{
					advance(frame) {
						if (frame.kind === "value") seen.push(frame.value);
					},
					end() {},
				},
				context,
			);
			try {
				if (update === "registry") registry.install(defineExtension({ name: "jobs", tasks: [task] }));
				else await root.commit((tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
				await vi.waitFor(() => expect(seen).toHaveLength(1));
				expect(Object.keys(seen[0]!.tasks)).toHaveLength(1);
				expect(reports).toEqual([failure, conversionError]);
				expect(delivered).toBe(1);
				expect((await runtime.inspect(context)).scheduling).toBe("paused");
			} finally {
				failed.detach();
				healthy.detach();
			}
		} finally {
			await runtime.close(context);
		}
	},
);

test("an unprintable document listener error uses a safe diagnostic and detaches once", async () => {
	const reports: unknown[] = [],
		ends: unknown[] = [];
	const failure = {
		[Symbol.toPrimitive]() {
			throw new Error("No primitive value");
		},
	};
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			models: createModels(),
			registry: createRegistry(),
			onReport: ({ error }) => reports.push(error),
		},
		context,
	);
	let calls = 0;
	try {
		await runtime.observeCommits({
			advance() {
				calls++;
				throw failure;
			},
			end: (value) => ends.push(value),
		});
		await runtime.root(context);
		expect(calls).toBe(1);
		expect(reports).toEqual([failure]);
		expect(ends).toEqual([{ kind: "listener_error", error: new Error("[object Object]") }]);
		await runtime.close(context);
		expect(calls).toBe(1);
		expect(ends).toHaveLength(1);
	} finally {
		await runtime.close(context);
	}
});

test("detaching a graph while a registry refresh is queued does not deliver to the detached viewer", async () => {
	const registry = createRegistry(),
		reports: unknown[] = [],
		seen: unknown[] = [];
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry, onReport: ({ error }) => reports.push(error) },
		context,
	);
	try {
		const root = await runtime.root(context);
		const id = await root.commit((tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
		const observation = await runtime.observeTaskGraph(
			{
				advance: (frame) => {
					seen.push(frame);
				},
				end() {},
			},
			context,
		);
		expect(observation.value.tasks[String(id)]?.blocked).toBe("missing_task");
		registry.install(defineExtension({ name: "jobs", tasks: [task] }));
		observation.detach();
		const current = await runtime.watchTaskGraph(context);
		try {
			expect(current.value.tasks[String(id)]?.blocked).toBeUndefined();
			expect(seen).toEqual([]);
			expect(reports).toEqual([]);
		} finally {
			await current.stop();
		}
	} finally {
		await runtime.close(context);
	}
});

test("a storage failure during graph refresh settles viewers and closes the failed storage", async () => {
	const failure = new Error("Graph storage became unavailable");
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	class Storage extends MemoryStorage {
		failNext = false;
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			if (this.failNext) {
				this.failNext = false;
				entered.resolve();
				await release.promise;
				throw failure;
			}
			return super.commit(...args);
		}
	}
	const storage = new Storage(),
		registry = createRegistry();
	const runtime = await Runtime.open(storage, { models: createModels(), registry }, context);
	try {
		const root = await runtime.root(context);
		await root.commit((tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
		const view = await runtime.watchTaskGraph(context);
		view.start(async () => {});
		storage.failNext = true;
		const write = root.commit((tx) => tx.appendEntry(root.id, { kind: "unstored" }), context);
		const rejected = expect(write).rejects.toThrow(failure.message);
		await entered.promise;
		registry.install(defineExtension({ name: "jobs", tasks: [task] }));
		release.resolve();
		await rejected;
		expect(await view.closed).toEqual({ kind: "failed", error: failure });
		expect(await runtime.closed).toEqual({ kind: "failed", error: failure });
		await expect(storage.scanTasks({}, 10, undefined, context)).rejects.toThrow("MemoryStorage is closed");
	} finally {
		release.resolve();
		await runtime.close(context);
	}
});
