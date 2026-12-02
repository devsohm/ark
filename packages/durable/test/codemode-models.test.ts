import { createModels, createProvider, fauxAssistantMessage, fauxProvider, fauxToolCall, type Provider } from "@ark/ai";
import { InlineCodemodeSandbox, loadQuickJSWasm } from "@ark/codemode";
import { BACKGROUND_CONTEXT as context, withoutAbortSignal } from "@ark/core/context";
import { expect, test } from "vitest";
import { createCodemodeExtension, type CodemodeToolOptions } from "../src/codemode/index.ts";
import { createRegistry, Runtime, MemoryStorage, ToolResultEntry, UsageDoc } from "../src/index.ts";

const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };
const question = '{state:{},questions:{ok:{type:"bool",instructions:"Check",criteria:{true:"yes",false:"no"}}}}';

async function open(
	classify: NonNullable<Provider["classify"]>,
	globals: CodemodeToolOptions["globals"] = [],
	onFinished: () => void = () => {},
	detachedSignal = false,
) {
	const models = createModels(),
		chat = fauxProvider(),
		registry = createRegistry();
	models.setProvider(chat.provider);
	const metadata = {
		provider: "local",
		api: "local",
		baseUrl: "https://local.invalid",
		input: ["text" as const, "image" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	models.setProvider(
		createProvider({
			id: "local",
			auth: { apiKey: { name: "Local", resolve: async () => ({ auth: {} }) } },
			models: [
				{ ...metadata, type: "classifier", id: "check", name: "Check", contextWindow: 1000 },
				{ ...metadata, type: "image", id: "draw", name: "Draw", output: ["image"] },
			],
			classifiers: { local: { classify } },
			images: {
				local: {
					generateImages: async (_model, _request, options) => {
						if (detachedSignal) expect(options?.signal).toBeUndefined();
						return {
							api: "local",
							provider: "local",
							model: "draw",
							output: [image, image],
							stopReason: "stop",
							timestamp: 0,
						};
					},
				},
			},
		}),
	);
	class Sandbox extends InlineCodemodeSandbox {
		override start(...args: Parameters<InlineCodemodeSandbox["start"]>) {
			const run = super.start(...args);
			void run.result.then(onFinished);
			return run;
		}
	}
	const sandbox = new Sandbox({ wasm: loadQuickJSWasm() });
	const extension = createCodemodeExtension({ sandbox, globals });
	registry.install(
		detachedSignal
			? {
					...extension,
					tools: extension.tools?.map((tool) => ({
						...tool,
						execute: (args, api, ctx) => tool.execute(args, api, withoutAbortSignal(ctx)),
					})),
				}
			: extension,
	);
	const runtime = await Runtime.open(new MemoryStorage(), { registry, models }, context);
	const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
	let sequence = 0;
	return {
		runtime,
		async run(code: string) {
			const id = `script-${++sequence}`;
			chat.setResponses([
				fauxAssistantMessage([fauxToolCall("codemode", { code }, { id })], { stopReason: "toolUse" }),
				fauxAssistantMessage("Finished"),
			]);
			expect((await (await conversation.submit({ type: "input", content: "Run" }, context)).wait(context)).status).toBe(
				"done",
			);
			const message = (await conversation.entries({}, 100, undefined, context)).items
				.filter(ToolResultEntry.is)
				.flatMap((entry) => entry.model ?? [])
				.find((item) => item.role === "toolResult" && item.toolCallId === id);
			if (message?.role !== "toolResult") throw new Error("Missing script result");
			expect(message.isError, JSON.stringify(message.content)).toBe(false);
			return {
				message,
				text: message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n"),
				usage: await runtime.snapshot(UsageDoc, conversation.id, context),
			};
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
			await sandbox.close();
		},
	};
}

test("sandbox model requests share four slots and charge each result once", async () => {
	const gate = Promise.withResolvers<void>();
	const started: number[] = [];
	let active = 0,
		maximum = 0;
	await using app = await open(async (model, request) => {
		started.push(Number(request.state.index));
		maximum = Math.max(maximum, ++active);
		await gate.promise;
		active--;
		return {
			api: model.api,
			provider: model.provider,
			model: model.id,
			timestamp: 0,
			stopReason: "stop",
			answers: { ok: { type: "bool", probability: Number(request.state.index) / 8 } },
			usage: {
				input: 3,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 4,
				cost: { input: 0.01, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
			},
		};
	});
	const pending = app.run(
		`const requests=Array.from({length:8},(_,index)=>{const request=${question}; request.state.index=index; return models.classify({provider:"local",id:"check"},request);}); return (await Promise.all(requests)).map(item=>item.answers.ok.probability);`,
	);
	try {
		await expect.poll(() => started.length).toBe(4);
		expect(active).toBe(4);
	} finally {
		gate.resolve();
		await pending;
	}
	const result = await pending;
	const body = result.message.content[1];
	if (body?.type !== "text") throw new Error("Missing return value");
	expect(JSON.parse(body.text)).toEqual([0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
	expect(started.toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
	expect(maximum).toBe(4);
	expect(result.usage?.tools["ark.codemode.models.classify"]).toMatchObject({ input: 24, output: 8, totalTokens: 32 });
	expect(result.usage?.tools["ark.codemode.models.classify"]?.cost.total).toBeCloseTo(0.08);
});

test("a completed script leaves queued model requests unstarted", async () => {
	const gate = Promise.withResolvers<void>(),
		fourStarted = Promise.withResolvers<void>();
	let starts = 0;
	await using app = await open(
		async (model) => {
			if (++starts === 4) fourStarted.resolve();
			await gate.promise;
			return {
				api: model.api,
				provider: model.provider,
				model: model.id,
				timestamp: 0,
				stopReason: "stop",
				answers: {},
			};
		},
		[
			{
				name: "ready",
				execute: async () => {
					await fourStarted.promise;
					return null;
				},
			},
		],
		() => gate.resolve(),
	);
	try {
		const result = await app.run(
			`for(let i=0;i<7;i++) models.classify({provider:"local",id:"check"},${question}).catch(()=>{}); await ready(); return "complete";`,
		);
		expect(result.text).toContain("complete");
		gate.resolve();
		await app.runtime.waitForIdle(context);
		expect(starts).toBe(4);
	} finally {
		gate.resolve();
	}
});

test.each([undefined, "Local classifier unavailable"])(
	"model errors remain values with details=%s, private model tools stay hidden and unused images are reported",
	async (errorMessage) => {
		await using app = await open(async (model) => ({
			api: model.api,
			provider: model.provider,
			model: model.id,
			timestamp: 0,
			stopReason: "error",
			...(errorMessage === undefined ? {} : { errorMessage }),
			answers: {},
		}));
		const result = await app.run(
			`const failure=await models.classify({provider:"local",id:"check"},${question}); await models.generateImages({provider:"local",id:"draw"},{input:[{type:"text",text:"draw"}]}); return {failure, exposed: Object.keys(tools).some(name=>name.includes("models")) || ALL_TOOLS.some(tool=>tool.name.includes("models")), described: (await describeTool("ark.codemode.models.classify")) ?? null, found: (await searchTools("models classify generateImages")).length};`,
		);
		expect(result.text).toContain('"stopReason":"error"');
		if (errorMessage === undefined) expect(result.text).not.toContain('"errorMessage"');
		else expect(result.text).toContain('"errorMessage":"Local classifier unavailable"');
		expect(result.text).toContain('"exposed":false,"described":null,"found":0');
		expect(result.text).toContain("returned 2 images that the script did not show");
		expect(result.message.details).toMatchObject({
			calls: [
				{ name: "models.classify", status: "error" },
				{ name: "models.generateImages", status: "ok" },
			],
		});
		const shown = await app.run(
			'const result=await models.generateImages({provider:"local",id:"draw"},{input:[{type:"text",text:"draw"}]}); image(result.output[0]);',
		);
		expect(shown.message.content).toContainEqual(image);
		expect(shown.text).not.toContain("that the script did not show");
	},
);

test("classifier argument errors describe the rejected field without reaching the provider", async () => {
	let calls = 0;
	await using app = await open(async () => {
		calls++;
		throw new Error("Unexpected classification request");
	});
	const valid = { type: "bool", instructions: "Check", criteria: { true: "yes", false: "no" } };
	const cases: [unknown, string][] = [
		[null, "expects a context object"],
		[[], "expects a context object"],
		["prompt", "expects a context object"],
		[7, "expects a context object"],
		[{}, "context.state"],
		[{ state: [], questions: { ok: valid } }, "context.state"],
		[{ state: {}, images: {}, questions: { ok: valid } }, "context.images must be an array"],
		...[
			null,
			{ type: "text", data: "AA==", mimeType: "image/png" },
			{ type: "image", data: 7, mimeType: "image/png" },
			{ type: "image", data: "AA==", mimeType: null },
		].map((block): [unknown, string] => [
			{ state: {}, images: [block], questions: { ok: valid } },
			"context.images[0]",
		]),
		...[
			{ questions: null, field: "context.questions must map" },
			{ questions: {}, field: "context.questions must map" },
			{ questions: { ok: [] }, field: "context.questions.ok must be a question object" },
			{ questions: { ok: { ...valid, instructions: null } }, field: "instructions must be a string" },
			...[
				["choice", []],
				["choice", {}],
				["choice", { yes: 7 }],
				["score", {}],
				["score", []],
				["score", [7]],
				["bool", null],
				["bool", { true: 1, false: "no" }],
				["bool", { true: "yes" }],
				["other", {}],
			].map(([type, criteria]) => ({
				questions: { ok: { type, criteria, instructions: "Check" } },
				field: "context.questions.ok",
			})),
		].map(({ questions, field }): [unknown, string] => [{ state: {}, questions }, field]),
	];
	const result = await app.run(
		`const errors=[]; for(const input of ${JSON.stringify(cases.map(([input]) => input))}) { try { await models.classify({provider:"local",id:"check"},input); errors.push(null); } catch(error) { errors.push(error.message); } } return errors;`,
	);
	const body = result.message.content[1];
	if (body?.type !== "text") throw new Error("Missing validation results");
	expect(JSON.parse(body.text)).toEqual(cases.map(([, field]) => expect.stringContaining(field)));
	expect(calls).toBe(0);
});

test("image requests reject empty and malformed blocks before producing output", async () => {
	await using app = await open(async () => {
		throw new Error("Unexpected classification request");
	});
	const contexts = [
		null,
		[],
		{},
		{ input: [] },
		{ input: [null] },
		{ input: [{ type: "text", text: 7 }] },
		{ input: [{ type: "image", data: "AA==" }] },
	];
	const result = await app.run(
		`const errors=[]; for(const input of ${JSON.stringify(contexts)}) { try { await models.generateImages({provider:"local",id:"draw"},input); errors.push(null); } catch(error) { errors.push(error.message); } } return errors;`,
	);
	const body = result.message.content[1];
	if (body?.type !== "text") throw new Error("Missing validation results");
	expect(JSON.parse(body.text)).toEqual(contexts.map(() => expect.stringContaining("Expected context:")));
	expect(result.message.content.some((block) => block.type === "image")).toBe(false);
});

test("catalog errors remain catchable and unknown models remain absent", async () => {
	await using app = await open(async () => {
		throw new Error("Unexpected classification request");
	});
	const result = await app.run(
		`const errors=[]; for(const request of [()=>models.getModelsOfType("missing"),()=>models.getModelsOfType("chat",7),()=>models.getAvailableOfType("chat",[]),()=>models.getModelOfType("chat",{}),()=>models.getModelOfType("chat",null)]) { try { await request(); errors.push(null); } catch(error) { errors.push(error.message); } } return {errors, missing:(await models.getModelOfType("image","local","absent"))??null, available:(await models.getModelsOfType("image",null)).map(model=>model.id)};`,
	);
	const body = result.message.content[1];
	if (body?.type !== "text") throw new Error("Missing catalog results");
	expect(JSON.parse(body.text)).toEqual({
		errors: [
			expect.stringContaining("Unknown model type"),
			expect.stringContaining("provider must be a string"),
			expect.stringContaining("provider must be a string"),
			expect.stringContaining("expects three strings"),
			expect.stringContaining("expects three strings"),
		],
		missing: null,
		available: ["draw"],
	});
});

test("model identity is resolved from the host catalog while valid classifier input is preserved", async () => {
	const received: unknown[] = [];
	await using app = await open(async (model, request) => {
		received.push({
			baseUrl: model.baseUrl,
			headers: model.headers,
			state: request.state,
			images: request.images,
			questions: Object.keys(request.questions),
		});
		return { api: model.api, provider: model.provider, model: model.id, timestamp: 0, stopReason: "stop", answers: {} };
	});
	const result = await app.run(
		`const errors=[]; for(const model of [null,[],{}, {provider:7,id:"check"},{provider:"local",id:"absent"},{provider:"local",id:"draw"},{a:1,b:2,c:3,d:4,e:5,f:6,g:7}]) { try { await models.classify(model,{}); errors.push(null); } catch(error) { errors.push(error.message); } } const result=await models.classify({provider:"local",id:"check",baseUrl:"https://untrusted.invalid",headers:{authorization:"untrusted"}},{state:{text:"inspect"},images:[${JSON.stringify(image)}],questions:{choice:{type:"choice",instructions:"Choose",criteria:{yes:"yes"}},score:{type:"score",instructions:"Rank",criteria:["low","high"]},bool:{type:"bool",instructions:"Check",criteria:{true:"yes",false:"no"}}}}); return {errors,stop:result.stopReason};`,
	);
	const body = result.message.content[1];
	if (body?.type !== "text") throw new Error("Missing model results");
	expect(JSON.parse(body.text)).toEqual({
		errors: [
			expect.stringContaining("expects a classifier model"),
			expect.stringContaining("expects a classifier model"),
			expect.stringContaining("expects a classifier model"),
			expect.stringContaining("expects a classifier model"),
			expect.stringContaining("Unknown classifier model"),
			expect.stringContaining("is an image model"),
			expect.stringContaining("a, b, c, d, e, f, ..."),
		],
		stop: "stop",
	});
	expect(received).toEqual([
		{
			baseUrl: "https://local.invalid",
			headers: undefined,
			state: { text: "inspect" },
			images: [image],
			questions: ["choice", "score", "bool"],
		},
	]);
});

test("background model helpers omit a caller signal for classifier and image requests", async () => {
	let classified = 0;
	await using app = await open(
		async (model, _request, options) => {
			classified++;
			expect(options?.signal).toBeUndefined();
			return {
				api: model.api,
				provider: model.provider,
				model: model.id,
				timestamp: 0,
				stopReason: "stop",
				answers: { ok: { type: "bool", probability: 1 } },
			};
		},
		[],
		() => {},
		true,
	);
	const result = await app.run(
		`const classified=await models.classify({provider:"local",id:"check"},${question}); const generated=await models.generateImages({provider:"local",id:"draw"},{input:[{type:"text",text:"draw a dot"}]}); return "probability="+classified.answers.ok.probability+"; images="+generated.output.length;`,
	);
	expect(classified).toBe(1);
	expect(result.text).toContain("probability=1; images=2");
});
