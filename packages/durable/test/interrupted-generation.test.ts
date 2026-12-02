import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import { expect, test, vi } from "vitest";
import { AssistantEntry, CompactionTask, createRegistry, Runtime, LiveDoc, type TaskId } from "../src/index.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

for (const phase of ["request", "poll"] as const)
	for (const recordedStatus of ["running", "pending"] as const)
		for (const retry of [false, true])
			test(`reopening ${recordedStatus} ${phase} ${retry ? "retries the saved input" : "settles without resending"}`, async () => {
				const directory = await mkdtemp(join(tmpdir(), "ark-interrupted-generation-"));
				const open = () => openNodeSqliteStorage(join(directory, "session.sqlite"));
				const models = createModels(),
					provider = fauxProvider({ deferred: { pollAfterMs: 60000 } }),
					registry = createRegistry();
				models.setProvider(provider.provider);
				provider.setResponses([
					fauxAssistantMessage("Saved deferred answer"),
					fauxAssistantMessage("Fresh retry answer"),
				]);
				const options = {
					models,
					registry,
					settings: {
						stream: { deferred: true },
						retry: { enabled: retry, maxRetries: 1, baseDelayMs: 1 },
						compaction: { enabled: false },
					},
				};
				let runtime = await Runtime.open(await open(), options, context);
				try {
					const conversation = await runtime.root(context, {
						agent: { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "high" },
					});
					const receipt = await conversation.submit(
						{ type: "input", content: "Recover this admitted request", requestId: "saved-input" },
						context,
					);
					await vi.waitFor(async () =>
						expect((await runtime.snapshot(LiveDoc, conversation.id, context))?.generation?.deferred).toBeDefined(),
					);
					const taskId = (await runtime.snapshot(LiveDoc, conversation.id, context))!.run!.taskId;
					await runtime.close(context);
					const storage = await open();
					let savedCompaction: TaskId<JsonValue> | undefined;
					try {
						const task = await storage.task(taskId, context);
						if (task?.state.status !== "sleeping") throw new Error("Expected the persisted deferred request");
						const poll = task.state.checkpoint;
						if (poll === null || typeof poll !== "object" || Array.isArray(poll) || poll.phase !== "poll")
							throw new Error("Expected a poll checkpoint");
						if (poll.model === undefined || poll.cutoff === undefined) throw new Error("Missing saved model request");
						const compacted =
							phase === "request" && recordedStatus === "running" && retry
								? await storage.mintId<TaskId<JsonValue>>()
								: undefined;
						savedCompaction = compacted;
						if (compacted !== undefined)
							await commitWrites(
								storage,
								[
									{
										type: "task",
										value: {
											id: compacted,
											kind: CompactionTask.definition.name,
											version: CompactionTask.definition.version,
											input: { reason: "manual" },
											conversationId: conversation.id,
											background: false,
											abortRequested: false,
											state: { status: "terminal", outcome: { status: "completed", result: {} } },
										},
									},
								],
								context,
							);
						const checkpoint: JsonValue =
							phase === "poll"
								? { ...poll, pollAt: 0 }
								: {
										phase: "request",
										attempt: 1,
										model: poll.model,
										cutoff: poll.cutoff,
										thinkingLevel: "high",
										streamOptions: {},
									};
						await commitWrites(
							storage,
							[
								{
									type: "task",
									value: {
										...task,
										...(recordedStatus === "pending" ? { restarts: 0 } : {}),
										state: {
											status: recordedStatus,
											checkpoint: { ...checkpoint, ...(compacted === undefined ? {} : { compacted }) },
										},
									},
								},
							],
							context,
						);
					} finally {
						await storage.close(context);
					}
					runtime = await Runtime.open(
						await open(),
						{ ...options, settings: { ...options.settings, stream: { deferred: false } } },
						context,
					);
					expect((await runtime.inspect(context)).scheduling).toBe("paused");
					const retries: unknown[] = [];
					runtime.observeCommits({
						advance(publication) {
							for (const change of publication.changes) {
								if (change.type !== "task" || change.value.id !== taskId) continue;
								const checkpoint = change.value.state.checkpoint;
								if (
									checkpoint &&
									typeof checkpoint === "object" &&
									!Array.isArray(checkpoint) &&
									checkpoint.phase === "retry"
								)
									retries.push(checkpoint.compacted);
							}
						},
						end() {},
					});
					runtime.resume();
					const restored = await runtime.submission(receipt.id, context);
					if (!restored) throw new Error("The admitted submission was lost");
					const settled = await restored.wait(context);
					expect(settled).toMatchObject(retry ? { status: "done" } : { status: "unanswered", reason: "interrupted" });
					await runtime.waitForIdle(context);
					expect([...new Set(retries)]).toEqual(retry ? [savedCompaction] : []);
					const resumed = await runtime.conversation(conversation.id, context);
					if (!resumed) throw new Error("The conversation was lost");
					expect(
						(await resumed.submit({ type: "input", content: "duplicate", requestId: "saved-input" }, context)).id,
					).toBe(receipt.id);
					const answers = (await resumed.entries({ order: "ascending" }, 100, undefined, context)).items.filter(
						AssistantEntry.is,
					);
					expect(answers).toHaveLength(retry ? 1 : 0);
					if (retry)
						expect(answers[0]!.model?.[0]).toMatchObject({
							content: [{ type: "text", text: phase === "poll" ? "Saved deferred answer" : "Fresh retry answer" }],
						});
					expect(provider.state.callCount).toBe(retry && phase === "request" ? 2 : 1);
					expect(provider.state.cancelledDeferred).toHaveLength(!retry && phase === "poll" ? 1 : 0);
				} finally {
					await runtime.close(context);
					await rm(directory, { recursive: true, force: true });
				}
			});
