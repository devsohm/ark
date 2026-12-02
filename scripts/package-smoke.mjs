import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context, traceIn, withTelemetry } from "@ark/core/context";
import { InMemoryTelemetryContext } from "@ark/telemetry";
import { renderTrace } from "@ark/telemetry/render";
import {
	Runtime,
	createRegistry,
	defineDoc,
	defineTool,
	ProviderDoc,
	ToolResultEntry,
	DEFAULT_COMPACTION_POLICY,
	DEFAULT_PROGRESS_POLICY,
	DEFAULT_RESTART_LIMIT,
	DEFAULT_RETRY_POLICY,
	ROOT_CONVERSATION_ID,
	MemoryStorage,
} from "@ark/durable";
import { createStorageConformance } from "@ark/durable/conformance";
import {
	createModels,
	Type,
	fauxProvider,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	StreamingJsonParser,
} from "@ark/ai";
import { constant } from "@ark/core/state";
import { openStore, sqliteBackend } from "@ark/core/store";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { registerLazyOAuthFlows } from "@ark/ai/lazy-oauth";
import { registerLazyBedrockProvider } from "@ark/ai/lazy-bedrock-provider";
import { StoreStorage } from "@ark/durable/storage/store";
import { openNodeSqliteStorage } from "@ark/durable/storage/sqlite/node";
import { Connection, RemoteExecutionEnv, localDaemon, openProcess } from "@ark/environments";
import { CodingTools, imageLimits } from "@ark/durable/tools";
import { createNodePhotonImages } from "@ark/durable/images/node";
import { createFitImagesExtension, fitImage, fitImages } from "@ark/durable/images/fit";
import { createCodemodeExtension, CodemodeStoreDoc } from "@ark/durable/codemode";
import { CodemodeSandbox } from "@ark/codemode";
const storageChecks = createStorageConformance({
	assertions: {
		ok: assert.ok,
		strictEqual: assert.strictEqual,
		deepEqual: assert.deepStrictEqual,
		partialDeepEqual: assert.partialDeepStrictEqual,
		greaterThan: (actual, expected) => assert.ok(actual > expected),
		rejects: async (operation, message) => assert.rejects(operation, (error) => String(error).includes(message)),
	},
	withStorage: async (use) => {
		const storage = new MemoryStorage();
		try {
			await use(storage);
		} finally {
			await storage.close(context);
		}
	},
});
for (const check of storageChecks) await check.run();
assert.equal(typeof registerLazyOAuthFlows, "function");
assert.equal(typeof registerLazyBedrockProvider, "function");
const parser = new StreamingJsonParser();
parser.append('{"text":"one');
const partial = parser.snapshot();
assert.deepEqual(partial, { text: "one" });
parser.append(' two"}');
assert.deepEqual(parser.snapshot(), { text: "one two" });
assert.deepEqual(partial, { text: "one" });
const fixed = constant({ value: 1 });
const fixedWatch = await fixed.watch(context);
assert.equal(fixedWatch.value, fixed.value);
assert.deepEqual(await fixedWatch.stop(), { kind: "stopped" });
const telemetry = new InMemoryTelemetryContext();
assert.equal(
	renderTrace([
		{
			id: "installed",
			traceId: "installed",
			name: "archive",
			startedMs: 10,
			endedMs: 13,
			attributes: {},
			events: [],
			links: [],
			status: { status: "ok" },
		},
	]),
	"archive (3ms)",
);
const receiver = new InMemoryTelemetryContext();
await traceIn(
	{ name: "installed" },
	async (child) => {
		telemetry.counter("requests").add(1, { mode: "installed" }, child.telemetry);
		const carrier = telemetry.inject(child.telemetry);
		assert.ok(carrier);
		await receiver.extract(JSON.parse(JSON.stringify(carrier))).startSpan({ name: "received" }, () => 42);
	},
	withTelemetry(telemetry, context),
);
assert.deepEqual(
	telemetry.getSpans().map((span) => [span.name, span.settled]),
	[["installed", true]],
);
assert.deepEqual(
	receiver.getSpans().map((span) => span.name),
	["received"],
);
assert.deepEqual(receiver.getSpans()[0].parentContext, telemetry.getSpans()[0].context);
assert.deepEqual(
	telemetry.getMetrics().map((measurement) => [measurement.name, measurement.value]),
	[["requests", 1]],
);

assert.equal(DEFAULT_RESTART_LIMIT, 5);
assert.equal(DEFAULT_RETRY_POLICY.maxRetries, 3);
assert.equal(DEFAULT_COMPACTION_POLICY.reserveTokens, 16384);
assert.equal(DEFAULT_PROGRESS_POLICY.partialIntervalMs, 100);
assert.equal("classifierJson" in (await import("@ark/ai/api/shared/classifier-shared")), false);
assert.equal("openRouterModelSchema" in (await import("@ark/ai/providers/openrouter-api")), false);
assert.equal("isOpenRouterModel" in (await import("@ark/ai/providers/openrouter-api")), false);
const aiExports = JSON.parse(
	await readFile(new URL("../package.json", import.meta.resolve("@ark/ai")), "utf8"),
).exports;
for (const [subpath, target] of Object.entries(aiExports))
	if (target === null)
		assert.throws(() => import.meta.resolve(`@ark/ai/${subpath.slice(2)}`), {
			code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
		});
const cwd = await mkdtemp(join(tmpdir(), "ark-public-"));
const envConnection = new Connection({ command: [localDaemon()] });
const Counter = defineDoc({
	checkpointWhen: () => false,
	kind: "counter",
	scope: "session",
	version: 1,
	initial: () => ({ count: 0 }),
});
const models = createModels(),
	faux = fauxProvider(),
	registry = createRegistry(),
	reports = [],
	events = [];
models.setProvider(faux.provider);
const sandbox = new CodemodeSandbox();
let runtime, subscription;
const openRuntime = async () =>
	Runtime.open(
		await openNodeSqliteStorage(join(cwd, "session.sqlite")),
		{
			models,
			registry,
			env: () =>
				new RemoteExecutionEnv({
					connection: envConnection,
					id: "installed:remote",
					cwd,
				}),
			onReport: ({ error }) => reports.push(error),
		},
		context,
	);
try {
	const pipeOutput = [];
	const program = await openProcess(envConnection, {
		cwd,
		argv: [process.execPath, "-e", "process.stdin.pipe(process.stdout)"],
		onStdout: (bytes) => pipeOutput.push(bytes),
	});
	program.write(new Uint8Array([1, 255, 13, 10]));
	program.closeStdin();
	assert.equal(await program.exited, 0);
	assert.deepEqual([...Buffer.concat(pipeOutput)], [1, 255, 13, 10]);
	const sharedFile = join(cwd, "shared.sqlite");
	let store = await openStore(sqliteBackend(await openNodeSqliteDatabase(sharedFile)), context);
	let storage = await StoreStorage.open(store, "installed", context);
	try {
		let receipt;
		const stored = await storage.commit(
			[[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }]],
			(index, seq) => {
				assert.equal(index, 0);
				receipt = seq;
			},
			context,
		);
		assert.deepEqual(stored, { kind: "stored", stored: 1 });
		assert.equal(typeof receipt, "number");
	} finally {
		await storage.close(context);
		await store.close(context);
	}
	store = await openStore(sqliteBackend(await openNodeSqliteDatabase(sharedFile)), context);
	try {
		storage = await StoreStorage.open(store, "installed", context);
		assert.deepEqual(await storage.conversation(ROOT_CONVERSATION_ID, context), { id: ROOT_CONVERSATION_ID });
		await storage.close(context);
	} finally {
		await store.close(context);
	}
	registry.install(CodingTools);
	registry.install(createCodemodeExtension({ sandbox, models: false }));
	registry.install({
		name: "counter",
		tools: [
			defineTool({
				name: "increment",
				description: "Increment the persisted counter",
				parameters: Type.Object({ by: Type.Number() }),
				structuredOutputSchema: Type.Object({ count: Type.Number() }),
				execute: async (args) => ({
					structuredOutput: {
						count: await runtime.commit(async (tx) => {
							const state = await tx.doc(Counter);
							state.count += args.by;
							return state.count;
						}, context),
					},
				}),
			}),
		],
	});
	runtime = await openRuntime();
	let root = await runtime.root(context, {
		agent: { model: { provider: "faux", modelId: "faux-1" } },
	});
	const identity = (await runtime.snapshot(ProviderDoc, root.id, context)).sessionId;
	const view = await root.watch(context);
	view.start((call) => {
		if (call.kind === "value") events.push(call.value.entries.length);
	});
	subscription = () => view.stop();
	faux.setResponses([
		fauxAssistantMessage(
			[
				fauxToolCall(
					"codemode",
					{
						code: 'const a=await tools.increment({by:1}); const b=await tools.increment({by:2}); await tools.write({path:"saved.txt",content:String(b.count)}); text([a.count,b.count,await tools.read({path:"saved.txt"})]);store("finished",true);',
					},
					{ id: "script" },
				),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("done")]),
	]);
	assert.equal((await (await root.submit({ type: "input", content: "run" }, context)).wait(context)).status, "done");
	assert.equal((await runtime.snapshot(Counter, context)).count, 3);
	assert.equal(await readFile(join(cwd, "saved.txt"), "utf8"), "3");
	assert.equal((await runtime.snapshot(CodemodeStoreDoc, root.id, context)).values.finished, true);
	const page = await root.entries({}, 1000, undefined, context);
	const result = page.items.find(ToolResultEntry.is);
	assert.equal(result.model[0].isError, false);
	assert.ok(result.model[0].content.some((item) => item.type === "text" && item.text === '[1,3,"3"]'));
	assert.equal(result.model[0].details.calls.length, 4);
	await subscription();
	subscription = undefined;
	await runtime.close(context);
	runtime = await openRuntime();
	root = await runtime.root(context);
	assert.equal((await runtime.snapshot(Counter, context)).count, 3);
	assert.equal((await runtime.snapshot(ProviderDoc, root.id, context)).sessionId, identity);
	assert.equal((await runtime.snapshot(CodemodeStoreDoc, root.id, context)).values.finished, true);
	assert.deepEqual(reports, []);
	const images = await createNodePhotonImages({ idleMs: 10 });
	const gif = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
	assert.deepEqual(
		await images.prepare(Uint8Array.from(Buffer.from(gif, "base64")), "image/gif", {
			maxWidth: 2000,
			maxHeight: 2000,
			maxBytes: 100000,
		}),
		{ data: gif, mimeType: "image/gif" },
	);
	const attachment = { type: "image", data: gif, mimeType: "image/gif" };
	assert.deepEqual(
		await fitImage(Uint8Array.from(Buffer.from(gif, "base64")), "image/gif", imageLimits(undefined), images),
		{
			kind: "fitted",
			image: attachment,
			notes: [],
		},
	);
	assert.deepEqual(await fitImages([attachment], imageLimits(undefined), images), { kind: "unchanged" });
	assert.equal(createFitImagesExtension(images).name, "fit-images");
	console.log(JSON.stringify({ counter: 3, viewUpdates: events.length, installed: true }));
} finally {
	envConnection.close();
	await subscription?.();
	await sandbox.close();
	await runtime?.close(context);
	await rm(cwd, { recursive: true, force: true });
}
