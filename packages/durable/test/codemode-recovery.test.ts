import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@ark/ai";
import { InlineCodemodeSandbox, loadQuickJSWasm } from "@ark/codemode";
import { BACKGROUND_CONTEXT as context, awaitWithContext } from "@ark/core/context";
import { afterEach, expect, test } from "vitest";
import { Type } from "typebox";
import { CodemodeStoreDoc, createCodemodeExtension } from "../src/codemode/index.ts";
import { CodemodeJournalDoc, CodemodeRunDoc } from "../src/codemode/codemode.ts";
import { NestedCallDoc } from "../src/agents/tool-execution.ts";
import {
	AssistantEntry,
	createSession,
	defineDoc,
	defineTool,
	LiveDoc,
	ToolResultEntry,
	ToolTask,
} from "../src/index.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { agent, closeSchedulers, open, root } from "./scheduler-support.ts";

const directories: string[] = [];
afterEach(async () => {
	await closeSchedulers();
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});
const Counter = defineDoc({
	kind: "code-recovery-effects",
	version: 1,
	scope: "session",
	initial: () => ({ calls: 0 }),
	checkpointWhen: () => false,
});

test.each([
	"resume",
	"namespace-metadata",
	"global-before-delivery",
	"sandbox-close",
	"version",
	"deadline",
	"fingerprint",
	"fingerprint-checkpoint-failure",
	"call-count",
	"call-count-after",
	"waiting-before-call",
	"early-before",
	"early-after",
	"early-after-without-idle-marker",
	"global-target",
	"global-arguments",
	"global-undefined-arguments",
	"tool-target",
	"tool-target-checkpoint-failure",
	"tool-arguments",
	"tool-undefined-arguments",
	"tool-replayed-arguments",
	"pending-tool-lookup-failure",
	"parallel-tool-lookup-failure",
	"snapshot-adapter-failure",
] as const)(
	"a saved code execution handles %s after reopening SQLite",
	async (scenario) => {
		const pendingGlobal = scenario === "global-before-delivery";
		const restoresNamespace = scenario === "namespace-metadata";
		const resumes = scenario === "resume" || scenario === "sandbox-close" || pendingGlobal || restoresNamespace;
		const extraRecordedCall = scenario === "early-after-without-idle-marker" || scenario === "waiting-before-call";
		const savedEffects = extraRecordedCall ? 2 : 1;
		const expectedEffects = pendingGlobal ? undefined : { calls: savedEffects };
		const refusesDecision =
			scenario === "fingerprint-checkpoint-failure" || scenario === "tool-target-checkpoint-failure";
		const failsLookup = scenario === "pending-tool-lookup-failure" || scenario === "parallel-tool-lookup-failure";
		const checkpointFailure = new Error("The resumed script decision could not be stored");
		const directory = await mkdtemp(join(tmpdir(), "ark-code-recovery-"));
		directories.push(directory);
		const file = join(directory, "session.sqlite");
		const entered = Promise.withResolvers<void>();
		let paused = true;
		const once = defineTool({
			name: "once",
			description: "Commit one effect",
			parameters: Type.Object({ label: Type.Optional(Type.String()) }),
			replay: "safe",
			async execute(_args, api, ctx) {
				await api.commit(async (tx) => {
					(await tx.doc(Counter)).calls++;
				}, ctx);
				return {
					output: [{ type: "text" as const, text: "7" }],
					...(scenario === "resume"
						? { diagnostics: [{ severity: "warn" as const, code: "truncated", message: "Partial saved answer" }] }
						: {}),
				};
			},
		});
		const wait = defineTool({
			name: "wait",
			description: "Wait for interruption",
			parameters: Type.Object({}),
			replay: "safe",
			async execute(_args, _api, ctx) {
				if (paused) {
					entered.resolve();
					await awaitWithContext(new Promise<void>(() => {}), ctx);
				}
				return { output: [{ type: "text" as const, text: "9" }] };
			},
		});
		const sandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() });
		let markerCalls = 0;
		const globals = [
			{
				name: "host_marker",
				async execute(_args: unknown, _api: unknown, ctx: typeof context) {
					markerCalls++;
					if (pendingGlobal && paused) {
						entered.resolve();
						await awaitWithContext(new Promise<void>(() => {}), ctx);
					}
					return "recorded";
				},
			},
		];
		const extension = createCodemodeExtension({ sandbox, models: false, globals });
		const effects = {
			name: "effects",
			tools: [once, wait],
			...(restoresNamespace
				? { namespace: { name: "Effects", description: "Current operations", instructions: "Current instructions" } }
				: {}),
		};
		const globalPrefix =
			scenario === "global-target" || scenario === "global-arguments" || scenario === "global-undefined-arguments";
		const prefix =
			scenario === "global-target"
				? 'await (load("alternate") ? tools.once({}) : host_marker({}));'
				: scenario === "global-undefined-arguments"
					? 'await (load("alternate") ? host_marker() : host_marker({label:"saved"}));'
					: scenario === "global-arguments"
						? 'await host_marker({label: load("alternate") ? "new" : "saved"});'
						: scenario === "early-before"
							? 'if(load("alternate")) return "short";'
							: "";
		const firstCall =
			scenario === "tool-target" || scenario === "tool-target-checkpoint-failure"
				? 'load("alternate") ? host_marker({}) : tools.once({})'
				: scenario === "tool-undefined-arguments"
					? 'load("alternate") ? tools.once() : tools.once({label:"saved"})'
					: scenario === "tool-arguments" || scenario === "tool-replayed-arguments"
						? 'tools.once({label:load("alternate") ? "new" : "saved"})'
						: "tools.once({})";
		const code =
			scenario === "parallel-tool-lookup-failure" || scenario === "snapshot-adapter-failure"
				? 'const [first,second]=await Promise.all([tools.once({}),tools.wait({})]); store("answer",{first,second}); return {first,second};'
				: pendingGlobal
					? 'const answer=await host_marker({}); store("answer",answer); return answer;'
					: scenario === "waiting-before-call"
						? 'const first=await tools.once({}); const pending=tools.wait({}); if(load("alternate")) {await pending; return "short";} await tools.once({}); await pending; return first;'
						: prefix +
							"const first=await (" +
							firstCall +
							");" +
							(scenario === "early-after" || extraRecordedCall ? 'if(load("alternate")) return "short";' : "") +
							(extraRecordedCall ? "await tools.once({});" : "") +
							"const second=await tools.wait({});" +
							(restoresNamespace
								? 'store("catalog",{namespace:await describeNamespace("Effects"),tools:(await searchTools("Commit",{namespace:"Effects"})).map(tool=>tool.name)});'
								: "") +
							'store("answer",{first,second}); return {first,second};';
		const tools = [...(extension.tools ?? []), once, wait];
		const options = {
			agent: async () => ({
				...agent,
				tools,
				callable: tools,
				extensions: [extension, effects],
			}),
		};
		const first = await open([ToolTask], { ...options, storage: await openNodeSqliteStorage(file) });
		const conversationId = await root(first.session);
		const id = await first.session.commit(async (tx) => {
			const entry = await tx.appendEntry(AssistantEntry, conversationId, {
				model: [
					fauxAssistantMessage(
						[
							fauxToolCall(
								"codemode",
								{
									code,
								},
								{ id: "script" },
							),
						],
						{ stopReason: "toolUse" },
					),
				],
			});
			const task = await tx.createTask(
				ToolTask,
				{ kind: "model", assistant: entry.id, callId: "script" },
				{ conversationId, ownership: { kind: "conversation" } },
			);
			(await tx.doc(LiveDoc, conversationId)).tools = [
				{ callId: "script", name: "codemode", taskId: task, status: "pending" },
			];
			return task;
		}, context);
		try {
			first.scheduler.resume();
			await entered.promise;
			if (scenario === "parallel-tool-lookup-failure" || scenario === "snapshot-adapter-failure")
				await expect
					.poll(async () => (await first.session.snapshot(CodemodeJournalDoc, id, context))?.entries.length)
					.toBe(1);
			if (scenario === "waiting-before-call") {
				await expect.poll(async () => (await first.session.snapshot(Counter, context))?.calls).toBe(2);
				await expect
					.poll(async () => (await first.session.snapshot(CodemodeJournalDoc, id, context))?.entries.length)
					.toBe(2);
			}
			expect(await first.session.snapshot(Counter, context)).toEqual(expectedEffects);
			expect((await first.session.snapshot(CodemodeJournalDoc, id, context))?.entries).toHaveLength(
				pendingGlobal ? 0 : globalPrefix || extraRecordedCall ? 2 : 1,
			);
			if (pendingGlobal) expect((await first.session.snapshot(CodemodeJournalDoc, id, context))?.firstIssued).toBe(1);
			if (scenario.startsWith("early-")) {
				await expect
					.poll(
						async () => (await first.session.snapshot(CodemodeJournalDoc, id, context))?.entries.at(-1)?.issuedAfter,
					)
					.toBe(extraRecordedCall ? 3 : 2);
			}
			if (scenario === "sandbox-close") {
				await sandbox.close();
				expect((await first.session.snapshot(CodemodeRunDoc, id, context))?.result).toBeUndefined();
				expect((await first.storage.task(id, context))?.state.status).toBe("running");
			}
			await first.session.close(context);
			await sandbox.close();
			if (!resumes || restoresNamespace) {
				const session = createSession(await openNodeSqliteStorage(file));
				try {
					await session.commit(async (tx) => {
						const run = await tx.doc(CodemodeRunDoc, id);
						if (!run.start) throw new Error("Missing saved run");
						if (restoresNamespace) {
							const namespace = run.start.namespaces.find((entry) => entry.name === "Effects");
							if (!namespace) throw new Error("The saved namespace is missing");
							delete namespace.description;
							delete namespace.instructions;
						}
						if (scenario === "version") run.start.version = 0;
						if (scenario === "deadline") run.start.deadline = 0;
						if (scenario === "fingerprint" || scenario === "fingerprint-checkpoint-failure")
							run.start.fingerprint = "previous-runtime";
						if (scenario === "call-count") (await tx.doc(CodemodeJournalDoc, id)).firstIssued = 99;
						if (scenario === "call-count-after") {
							const entry = (await tx.doc(CodemodeJournalDoc, id)).entries[0];
							if (!entry) throw new Error("The delivered result was not saved");
							entry.issuedAfter = 99;
						}
						if (
							scenario.startsWith("early-") ||
							scenario.startsWith("global-") ||
							scenario.startsWith("tool-") ||
							scenario === "waiting-before-call"
						)
							run.start.store.alternate = true;
						if (scenario === "tool-arguments" || scenario === "tool-undefined-arguments")
							(await tx.doc(CodemodeJournalDoc, id)).entries.length = 0;
						if (extraRecordedCall) {
							const entry = (await tx.doc(CodemodeJournalDoc, id)).entries[0];
							if (!entry) throw new Error("The first delivered result was not saved");
							delete entry.issuedAfter;
						}
					}, context);
				} finally {
					await session.close(context);
				}
			}
			paused = false;
			const resumedSandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() });
			const resumedExtension = createCodemodeExtension({ sandbox: resumedSandbox, models: false, globals });
			let refused = 0;
			const resumedTools = [...(resumedExtension.tools ?? []), once, wait].map((tool) => {
				if (scenario !== "snapshot-adapter-failure" || tool.name !== "codemode") return tool;
				return {
					...tool,
					execute: (...args: Parameters<typeof tool.execute>) => {
						// Fail only the tool adapter; nested tasks keep the normal session API.
						const api = new Proxy(args[1], {
							get(target, property) {
								const member = Reflect.get(target, property, target);
								if (property === "snapshot")
									return async (...values: unknown[]) => {
										if (values[0] === NestedCallDoc && values[2] === "c2") {
											refused++;
											throw checkpointFailure;
										}
										return Reflect.apply(member, target, values);
									};
								return typeof member === "function" ? member.bind(target) : member;
							},
						});
						return Reflect.apply(tool.execute, tool, [args[0], api, args[2]]);
					},
				};
			});
			const resumedStorage = await openNodeSqliteStorage(file);
			if (failsLookup) {
				const find = resumedStorage.findDocument.bind(resumedStorage);
				resumedStorage.findDocument = async (address, at, ctx) => {
					if (address.kind === NestedCallDoc.definition.kind && address.key === "c2") {
						refused++;
						throw checkpointFailure;
					}
					return find(address, at, ctx);
				};
			}
			if (refusesDecision) {
				const document = await resumedStorage.findDocument(
					{ kind: CodemodeRunDoc.definition.kind, scope: { kind: "task", taskId: id } },
					"current",
					context,
				);
				if (!document) throw new Error("The script run was not saved");
				const commit = resumedStorage.commit.bind(resumedStorage);
				resumedStorage.commit = async (batches, receive, ctx) => {
					if (
						batches.some((writes) =>
							writes.some((write) => write.type === "document.change" && write.id === document.id),
						)
					) {
						refused++;
						return { kind: "refused", stored: 0, refused: checkpointFailure };
					}
					return commit(batches, receive, ctx);
				};
			}
			const reopened = await open([ToolTask], {
				storage: resumedStorage,
				agent: async () => ({
					...agent,
					tools: resumedTools,
					callable: resumedTools,
					extensions: [resumedExtension, effects],
				}),
			});
			try {
				reopened.scheduler.resume();
				if (refusesDecision || failsLookup) {
					expect(await reopened.session.closed).toEqual({ kind: "failed", error: checkpointFailure });
					expect(refused).toBe(1);
					const inspect = createSession(await openNodeSqliteStorage(file));
					try {
						expect(await inspect.snapshot(Counter, context)).toEqual({ calls: 1 });
						expect((await inspect.snapshot(CodemodeRunDoc, id, context))?.result).toBeUndefined();
					} finally {
						await inspect.close(context);
					}
					return;
				}
				expect((await reopened.scheduler.waitForTask(id, context)).state).toMatchObject({
					status: "terminal",
					outcome: { status: scenario === "snapshot-adapter-failure" ? "failed" : "completed" },
				});
				const page = await reopened.storage.scanEntries({ conversationId }, 100, undefined, context);
				const message = page.items
					.filter(ToolResultEntry.is)
					.flatMap((entry) => entry.model ?? [])
					.find((message) => message.role === "toolResult" && message.toolCallId === "script");
				if (message?.role !== "toolResult") throw new Error("Missing resumed script result");
				const text = message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
				expect(message.isError).toBe(!resumes);
				expect(await reopened.session.snapshot(Counter, context)).toEqual(expectedEffects);
				if (pendingGlobal) {
					expect(markerCalls).toBe(2);
					expect(await reopened.session.snapshot(CodemodeStoreDoc, conversationId, context)).toEqual({
						values: { answer: "recorded" },
					});
					expect(text).toContain("recorded");
				} else if (resumes) {
					if (scenario === "resume") expect(text).toContain("[warn] tools.once: Partial saved answer");
					expect(await reopened.session.snapshot(CodemodeStoreDoc, conversationId, context)).toEqual({
						values: {
							answer: { first: "7", second: "9" },
							...(restoresNamespace
								? { catalog: { namespace: { name: "Effects", tools: ["once", "wait"] }, tools: ["once"] } }
								: {}),
						},
					});
					expect(text).toContain('{"first":"7","second":"9"}');
				} else if (scenario === "snapshot-adapter-failure") {
					expect(refused).toBe(1);
					expect(text).toContain(checkpointFailure.message);
					expect((await reopened.session.snapshot(CodemodeStoreDoc, conversationId, context))?.values).toEqual({});
					const next = await reopened.session.commit(
						(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
						context,
					);
					expect(next.id).not.toBe(conversationId);
				} else if (scenario === "tool-replayed-arguments") {
					expect(text).toContain("different path when resumed");
					expect(text).toContain("another tool or other arguments");
					expect((await reopened.session.snapshot(CodemodeStoreDoc, conversationId, context))?.values).toEqual({});
				} else if (scenario === "call-count-after" || scenario === "waiting-before-call") {
					expect(text).toContain("different path when resumed");
					expect(text, text).toContain(
						scenario === "call-count-after" ? "after result 1" : "it waits without making call 3",
					);
					expect((await reopened.session.snapshot(CodemodeStoreDoc, conversationId, context))?.values).toEqual({});
				} else {
					expect(text).toContain(
						{
							version: "started under code mode version 0",
							deadline: "deadline passed",
							fingerprint: "sandbox changed",
							"call-count": "different path when resumed",
							"early-before": "it ended after result 0",
							"early-after": "it ended after result 1",
							"early-after-without-idle-marker": "it ended after result 1",
							"global-target": "but was a call to host_marker",
							"global-undefined-arguments": "host_marker()",
							"tool-undefined-arguments": "tools.once()",
							"global-arguments": "but was a call to host_marker",
							"tool-target": "but was a tool call",
							"tool-arguments": "but was tools.once",
						}[scenario],
					);
					expect((await reopened.session.snapshot(CodemodeStoreDoc, conversationId, context))?.values).toEqual({});
				}
			} finally {
				await reopened.session.close(context);
				await resumedSandbox.close();
			}
		} finally {
			await first.session.close(context);
			await sandbox.close();
		}
	},
	15000,
);
