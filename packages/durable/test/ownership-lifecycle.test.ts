import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@ark/ai";
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineTask, Runtime, MemoryStorage, type Storage } from "../src/index.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

async function ownedWork(storage: Storage = new MemoryStorage()) {
	const gates = new Map<string, PromiseWithResolvers<void>>();
	const gate = (name: string) => {
		let value = gates.get(name);
		if (!value) {
			value = Promise.withResolvers<void>();
			gates.set(name, value);
		}
		return value;
	};
	const task = defineTask<string, { phase: "wait" }, null>({
		name: "owned-work",
		version: 1,
		initial: () => ({ phase: "wait" }),
		phases: {
			async wait(record, runtime, ctx) {
				await awaitWithContext(gate(record.input).promise, ctx);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		abort: (_record, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	const registry = createRegistry();
	registry.install({ name: "ownership", tasks: [task] });
	const runtime = await Runtime.open(storage, { models: createModels(), registry }, context);
	const root = await runtime.root(context);
	const tree = await root.commit(async (tx) => {
		const owner = await tx.createTask(task, "owner", { ownership: { kind: "conversation" } });
		const branch = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
		const child = await tx.createTask(task, "child", {
			ownership: { kind: "conversation" },
			conversationId: branch.id,
		});
		const background = await tx.createTask(task, "background", {
			ownership: { kind: "conversation" },
			conversationId: branch.id,
			background: true,
		});
		return { owner, branch: branch.id, child, background };
	}, context);
	runtime.resume();
	return { runtime, root, task, tree, registry, finish: (name: string) => gate(name).resolve() };
}

test("a completed owner waits for its foreground subtree while background work stays live", async () => {
	const { runtime, root, tree, finish } = await ownedWork();
	try {
		finish("owner");
		await expect.poll(async () => (await runtime.getTask(tree.owner, context))?.state.status).toBe("completing");
		expect((await runtime.getTask(tree.owner, context))?.state).toMatchObject({ outcome: { status: "completed" } });
		expect((await runtime.getTask(tree.child, context))?.state.status).not.toBe("terminal");
		finish("child");
		expect((await runtime.waitForTask(tree.owner, context)).state.outcome.status).toBe("completed");
		expect((await runtime.waitForTask(tree.child, context)).state.outcome.status).toBe("completed");
		await root.waitForIdle(context);
		expect((await runtime.getTask(tree.background, context))?.state.status).not.toBe("terminal");
		await runtime.abortTask(tree.background, context);
		expect((await runtime.waitForTask(tree.background, context)).state.outcome.status).toBe("aborted");
	} finally {
		await runtime.close(context);
	}
});

test("abort crosses owned conversations, preserves background work and permits later work under an ended owner", async () => {
	const { runtime, root, task, tree } = await ownedWork();
	try {
		await root.abort(context);
		for (const id of [tree.owner, tree.child])
			expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		expect((await runtime.getTask(tree.background, context))?.state.status).not.toBe("terminal");
		const branch = await runtime.conversation(tree.branch, context);
		if (!branch) throw new Error("The owned conversation was lost");
		const next = await branch.commit(
			(tx) => tx.createTask(task, "later", { ownership: { kind: "conversation" } }),
			context,
		);
		await expect.poll(async () => (await runtime.getTask(next, context))?.state.status).toBe("running");
		await branch.abort(context, { background: true });
		for (const id of [next, tree.background])
			expect((await runtime.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		await runtime.waitForIdle(context);
	} finally {
		await runtime.close(context);
	}
});

test("reopening SQLite restores ended owner edges before new work in their conversation becomes idle", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-owned-reopen-"));
	const path = join(directory, "session.sqlite");
	const app = await ownedWork(await openNodeSqliteStorage(path));
	let reopened: Awaited<ReturnType<typeof Runtime.open>> | undefined;
	try {
		app.finish("owner");
		app.finish("child");
		await app.runtime.waitForTask(app.tree.owner, context);
		await app.root.waitForIdle(context);
		await app.runtime.close(context);
		reopened = await Runtime.open(
			await openNodeSqliteStorage(path),
			{ models: createModels(), registry: app.registry },
			context,
		);
		const branch = await reopened.conversation(app.tree.branch, context);
		if (!branch) throw new Error("The owned conversation was not restored");
		const later = await branch.commit(
			(tx) => tx.createTask(app.task, "later", { ownership: { kind: "conversation" } }),
			context,
		);
		reopened.resume();
		const root = await reopened.root(context);
		let idle = false;
		const waiting = root.waitForIdle(context).then(() => {
			idle = true;
		});
		const running = reopened;
		await expect.poll(async () => (await running.getTask(later, context))?.state.status).toBe("running");
		expect(idle).toBe(false);
		app.finish("later");
		await waiting;
		expect((await reopened.waitForTask(later, context)).state.outcome.status).toBe("completed");
		expect((await reopened.getTask(app.tree.background, context))?.state.status).not.toBe("terminal");
		await branch.abort(context, { background: true });
		expect((await reopened.waitForTask(app.tree.background, context)).state.outcome.status).toBe("aborted");
	} finally {
		await app.runtime.close(context);
		await reopened?.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});
