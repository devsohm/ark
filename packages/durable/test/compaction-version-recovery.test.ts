import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { CompactionEntry, CompactionTask, createRegistry, Runtime, hook, LiveDoc, type TaskId } from "../src/index.ts";
import { openNodeJsonlStorage } from "../src/storage/jsonl/node.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

test.each(["sqlite", "jsonl"] as const)(
	"%s recovery reports an orphaned compaction to its waiting generation and allows a later turn",
	async (backend) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-compaction-version-"));
		const open = () =>
			backend === "sqlite"
				? openNodeSqliteStorage(join(directory, "session.sqlite"))
				: openNodeJsonlStorage(join(directory, "session.jsonl"), context);
		const provider = fauxProvider({ models: [{ id: "faux-1", contextWindow: 64 }] });
		const models = createModels();
		models.setProvider(provider.provider);
		const entered = Promise.withResolvers<TaskId>();
		const registry = createRegistry();
		registry.install({
			name: "hold-compaction",
			hooks: [
				hook(CompactionTask, {
					async beforeCompact(_input, api, ctx) {
						entered.resolve(api.taskId);
						await awaitWithContext(new Promise<void>(() => {}), ctx);
					},
				}),
			],
		});
		const settings = { compaction: { enabled: true, reserveTokens: 0, keepRecentTokens: 8, backgroundTokens: 0 } };
		let runtime = await Runtime.open(await open(), { models, registry, settings }, context);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			await conversation.commit(async (tx) => {
				await tx.appendEntry(conversation.id, {
					kind: "history",
					model: [{ role: "user", content: "requirements ".repeat(200), timestamp: 1 }],
				});
				await tx.appendEntry(conversation.id, {
					kind: "history",
					model: [fauxAssistantMessage("findings ".repeat(200))],
				});
			}, context);
			const submission = await conversation.submit({ type: "input", content: "Continue the work" }, context);
			const childId = await entered.promise;
			const ownerId = (await runtime.getTask(childId, context))?.owner;
			expect(ownerId).toBeDefined();
			await runtime.close(context);
			const storage = await open();
			try {
				const child = await storage.task(childId, context);
				if (!child || child.state.status === "terminal") throw new Error("The compaction must remain recoverable");
				// Represent a record saved by a newer SDK before reopening this older definition.
				await commitWrites(storage, [{ type: "task", value: { ...child, version: child.version + 1 } }], context);
			} finally {
				await storage.close(context);
			}
			runtime = await Runtime.open(await open(), { models, registry: createRegistry(), settings }, context);
			runtime.resume();
			expect((await runtime.inspect(context)).tasks.find(({ record }) => record.id === childId)?.state).toEqual({
				kind: "blocked",
				reason: "task_too_old",
			});
			const recovered = await runtime.submission(submission.id, context);
			if (!recovered) throw new Error("The saved input must still exist");
			await runtime.abortTask(childId, context);
			expect((await runtime.waitForTask(childId, context)).state.outcome).toEqual({
				status: "orphaned",
				reason: "task_too_old",
			});
			expect(await recovered.wait(context)).toMatchObject({
				status: "unanswered",
				reason: "model_error",
				detail: "Compaction failed: task_too_old",
			});
			await runtime.waitForIdle(context);
			expect(provider.state.callCount).toBe(0);
			const restored = await runtime.conversation(conversation.id, context);
			if (!restored) throw new Error("The saved conversation must still exist");
			expect((await restored.entries({}, 100, undefined, context)).items.filter(CompactionEntry.is)).toEqual([]);
			expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.run).toBeUndefined();
			await restored.configure({ compaction: { enabled: false } }, context);
			provider.setResponses([fauxAssistantMessage("The next turn finished")]);
			const next = await restored.submit({ type: "input", content: "Try another turn" }, context);
			expect(await next.wait(context)).toMatchObject({ status: "done" });
			expect(provider.state.callCount).toBe(1);
		} finally {
			await runtime.close(context);
			await rm(directory, { recursive: true, force: true });
		}
	},
);
