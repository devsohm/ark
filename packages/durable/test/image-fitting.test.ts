import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PhotonImage } from "@silvia-odwyer/photon/photon_rs.js";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	Type,
	type ImageContent,
	type TextContent,
} from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { beforeAll, expect, test } from "vitest";
import {
	createRegistry,
	defineTool,
	Runtime,
	hook,
	MemoryStorage,
	ToolResultEntry,
	ToolTask,
	type NestedToolExecutionResult,
	type Storage,
	type ToolRegistration,
} from "../src/index.ts";
import { createFitImagesExtension, fitImage, fitImages } from "../src/images/fit.ts";
import { createNodePhotonImages } from "../src/images/node.ts";
import { DEFAULT_IMAGE_LIMITS, imageLimits, type ImageProcessor } from "../src/tools/index.ts";
import { fromBase64, toBase64 } from "../src/tools/image-processor.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

let processor: ImageProcessor;
beforeAll(async () => {
	processor = await createNodePhotonImages({ worker: false });
});

function photograph(): Uint8Array {
	const pixels = new Uint8Array(48 * 24 * 4);
	for (let at = 0; at < pixels.length; at += 4) pixels.set([60, 140, 210, 255], at);
	const image = new PhotonImage(pixels, 48, 24);
	try {
		return image.get_bytes();
	} finally {
		image.free();
	}
}
function attachment(bytes = photograph(), mimeType = "image/png"): ImageContent {
	return { type: "image", data: toBase64(bytes), mimeType };
}
function dimensions(block: ImageContent): number[] {
	const image = PhotonImage.new_from_byteslice(fromBase64(block.data));
	try {
		return [image.get_width(), image.get_height()];
	} finally {
		image.free();
	}
}

test("image limits resolve each model override separately without changing defaults", () => {
	const model = fauxProvider({
		models: [{ id: "photo", inputLimits: { images: { resize: { maxWidth: 12 } } } }],
	}).getModel();
	expect(imageLimits(model)).toEqual({ maxWidth: 12, maxHeight: 2000, maxBytes: 4.5 * 1024 * 1024 });
	model.inputLimits = { images: { resize: { maxHeight: 80, maxBytes: 4096 } } };
	expect(imageLimits(model)).toEqual({ maxWidth: 2000, maxHeight: 80, maxBytes: 4096 });
	expect(imageLimits(undefined)).toEqual({ maxWidth: 2000, maxHeight: 2000, maxBytes: 4.5 * 1024 * 1024 });
});

test.each([0, 1, 8191, 8192, 8193, 20000])("image base64 round-trips %i binary bytes", (length) => {
	const bytes = Uint8Array.from({ length }, (_, i) => (i * 71) % 256);
	expect(fromBase64(toBase64(bytes))).toEqual(bytes);
});

test("a fitting image is still validated, and its byte signature overrides a wrong declared MIME type", async () => {
	const bytes = photograph();
	const declared: string[] = [];
	const observed: ImageProcessor = {
		async prepare(input, mimeType, limits) {
			declared.push(mimeType);
			expect(input).toEqual(bytes);
			expect(limits).toEqual(DEFAULT_IMAGE_LIMITS);
			return processor.prepare(input, mimeType, limits);
		},
	};
	expect(await fitImage(bytes, "image/jpeg", DEFAULT_IMAGE_LIMITS, observed)).toEqual({
		kind: "fitted",
		image: attachment(bytes),
		notes: [],
	});
	expect(declared).toEqual(["image/png"]);
});

test.each([
	{ reason: new Error("image service disconnected"), message: "image service disconnected" },
	{ reason: "decoder refused", message: "decoder refused" },
])("a processor failure becomes an omission carrying $message", async ({ reason, message }) => {
	const failing: ImageProcessor = {
		async prepare() {
			throw reason;
		},
	};
	expect(await fitImage(Uint8Array.of(17), "image/custom", DEFAULT_IMAGE_LIMITS, failing)).toEqual({
		kind: "omitted",
		note: `An image (image/custom) cannot be prepared for the model and was left out: ${message}.`,
	});
});

test("mixed attachments retain text positions and valid images while omitting corrupt data", async () => {
	const caption: TextContent = { type: "text", text: "An overview" };
	const ending: TextContent = { type: "text", text: "End of attachments" };
	const good = attachment();
	const invalid: ImageContent = { type: "image", data: "%%%", mimeType: "image/png" };
	const original = Object.freeze([caption, good, attachment(Uint8Array.of(1, 2)), invalid, ending]);
	const result = await fitImages(original, DEFAULT_IMAGE_LIMITS, processor);
	if (result.kind !== "fitted") throw new Error("Corrupt attachments were retained");
	expect(result.content).toEqual([caption, good, ending]);
	expect(result.content[0]).toBe(caption);
	expect(result.content[1]).toBe(good);
	expect(result.content[2]).toBe(ending);
	expect(result.notes).toHaveLength(2);
	expect(result.notes[0]).toBe("An image (image/png) cannot be prepared for the model and was left out.");
	expect(result.notes[1]).toMatch(/^An image \(image\/png\) cannot be prepared for the model and was left out: /);
	expect(original).toHaveLength(5);
});

test("fitting preserves the unchanged result and reports real resize and conversion metadata", async () => {
	const image = attachment();
	expect(await fitImages([{ type: "text", text: "Hello" }], DEFAULT_IMAGE_LIMITS, processor)).toEqual({
		kind: "unchanged",
	});
	expect(await fitImages([image], DEFAULT_IMAGE_LIMITS, processor)).toEqual({ kind: "unchanged" });
	const result = await fitImage(
		fromBase64(image.data),
		image.mimeType,
		{
			maxWidth: 12,
			maxHeight: 12,
			maxBytes: 4096,
		},
		processor,
	);
	if (result.kind !== "fitted") throw new Error("Resizing failed");
	expect(dimensions(result.image)).toEqual([12, 6]);
	expect(result.notes).toEqual([
		"Resized from 48x24 to 12x6. Multiply coordinates by 4.00 to map them to the original.",
	]);
	const bitmap = new Uint8Array(62);
	const header = new DataView(bitmap.buffer);
	bitmap.set([66, 77]);
	header.setUint32(2, bitmap.length, true);
	header.setUint32(10, 54, true);
	header.setUint32(14, 40, true);
	header.setUint32(18, 2, true);
	header.setUint32(22, 1, true);
	header.setUint16(26, 1, true);
	header.setUint16(28, 24, true);
	bitmap.set([0, 0, 255, 0, 255, 0], 54);
	const converted = await fitImage(bitmap, "image/bmp", DEFAULT_IMAGE_LIMITS, processor);
	if (converted.kind !== "fitted") throw new Error("Conversion failed");
	expect(converted.image.mimeType).toBe("image/png");
	expect(dimensions(converted.image)).toEqual([2, 1]);
	expect(converted.notes).toEqual(["Converted from image/bmp to image/png."]);
});

test("image preparation is sequential even when the processor waits for external work", async () => {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const started: number[] = [];
	const serial: ImageProcessor = {
		async prepare(bytes, mimeType) {
			started.push(bytes[0]!);
			if (bytes[0] === 1) {
				entered.resolve();
				await release.promise;
			}
			return { data: toBase64(bytes), mimeType };
		},
	};
	const pending = fitImages(
		[attachment(Uint8Array.of(1), "image/custom"), attachment(Uint8Array.of(2), "image/custom")],
		DEFAULT_IMAGE_LIMITS,
		serial,
	);
	try {
		await entered.promise;
		await Promise.resolve();
		expect(started).toEqual([1]);
	} finally {
		release.resolve();
	}
	expect(await pending).toEqual({ kind: "unchanged" });
	expect(started).toEqual([1, 2]);
});

async function open(tools: readonly ToolRegistration[], images = processor, storage: Storage = new MemoryStorage()) {
	const models = createModels();
	const provider = fauxProvider({
		models: [{ id: "photo", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 12 } } } }],
	});
	models.setProvider(provider.provider);
	const registry = createRegistry();
	registry.install({ name: "camera", tools });
	registry.install(createFitImagesExtension(images));
	const runtime = await Runtime.open(
		storage,
		{ models, registry, settings: { compaction: { enabled: false } } },
		context,
	);
	const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "photo" } } });
	return {
		runtime,
		conversation,
		provider,
		models,
		registry,
		storage,
		async run(name: string) {
			provider.setResponses([
				fauxAssistantMessage([fauxToolCall(name, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage("Completed"),
			]);
			const receipt = await conversation.submit({ type: "input", content: "Show an attachment" }, context);
			expect(await receipt.wait(context)).toMatchObject({ status: "done" });
			await runtime.waitForIdle(context);
			return (await conversation.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is);
		},
		async [Symbol.asyncDispose]() {
			await runtime.close(context);
		},
	};
}

test.each(["resize", "correct MIME", "unchanged", "text only"])(
	"the tool hook commits %s output and preserves diagnostics and details through a later model change",
	async (mode) => {
		const original = attachment(photograph(), mode === "correct MIME" ? "image/jpeg" : "image/png");
		const tool = defineTool({
			name: "camera",
			description: "Inspect a scene",
			parameters: Type.Object({}),
			async execute() {
				return {
					output: mode === "text only" ? [{ type: "text", text: "No photograph" } satisfies TextContent] : [original],
					details: { source: "camera" },
					diagnostics: [{ severity: "info", code: "camera", message: "Capture complete" }] as const,
				};
			},
		});
		await using app = await open([tool]);
		if (mode !== "resize") app.provider.getModel().inputLimits = undefined;
		const [entry] = await app.run("camera");
		const message = entry?.model?.[0];
		if (message?.role !== "toolResult") throw new Error("Missing committed tool result");
		expect(message.details).toEqual({ source: "camera" });
		expect(entry?.data?.diagnostics[0]).toEqual({ severity: "info", code: "camera", message: "Capture complete" });
		const block = message.content[0];
		if (mode === "text only") expect(block).toEqual({ type: "text", text: "No photograph" });
		else {
			if (block?.type !== "image") throw new Error("Missing image");
			expect(block.mimeType).toBe("image/png");
			expect(dimensions(block)).toEqual(mode === "resize" ? [12, 6] : [48, 24]);
			if (mode !== "resize") expect(block.data).toBe(original.data);
		}
		expect(entry?.data?.diagnostics).toHaveLength(mode === "resize" ? 2 : 1);
		if (mode === "resize") expect(entry?.data?.diagnostics[1]).toMatchObject({ severity: "info", code: "image" });
		await app.conversation.configure({ model: null }, context);
		expect((await app.conversation.context(context)).messages.find((m) => m.role === "toolResult")).toEqual(message);
	},
);

test("nested callers get their original image; the top-level result is fitted once", async () => {
	const original = attachment();
	let nested: NestedToolExecutionResult | undefined;
	let preparations = 0;
	const leaf = defineTool({
		name: "leaf",
		description: "Fetch an image",
		parameters: Type.Object({}),
		async execute() {
			return { output: [original] };
		},
	});
	const parent = defineTool({
		name: "parent",
		description: "Use a nested image",
		parameters: Type.Object({}),
		async execute(_args, api, ctx) {
			nested = await api.executeTool("leaf", {}, ctx);
			return { output: [original] };
		},
	});
	await using app = await open([parent, leaf], {
		async prepare(bytes, mimeType, limits) {
			preparations++;
			return processor.prepare(bytes, mimeType, limits);
		},
	});
	const [entry] = await app.run("parent");
	expect(nested).toMatchObject({ isError: false, structuredOutput: original, diagnostics: [] });
	expect(preparations).toBe(1);
	const block = entry?.model?.[0]?.role === "toolResult" ? entry.model[0].content[0] : undefined;
	if (block?.type !== "image") throw new Error("Missing top-level fitted image");
	expect(dimensions(block)).toEqual([12, 6]);
});

test("an earlier result hook can supply an image without diagnostics", async () => {
	const tool = defineTool({
		name: "capture",
		description: "Capture a scene",
		parameters: Type.Object({}),
		async execute() {
			return { output: [{ type: "text", text: "Capture available" } satisfies TextContent] };
		},
	});
	await using app = await open([tool]);
	const fit = app.registry.snapshot().extension("fit-images");
	if (!fit) throw new Error("Missing fitting extension");
	app.registry.uninstall(fit);
	app.registry.install({
		name: "attachments",
		hooks: [
			hook(ToolTask, {
				afterTool() {
					return { output: [attachment()] };
				},
			}),
		],
	});
	app.registry.install(fit);
	const [entry] = await app.run("capture");
	expect(entry?.data?.diagnostics).toEqual([
		{
			severity: "info",
			code: "image",
			message: "Resized from 48x24 to 12x6. Multiply coordinates by 4.00 to map them to the original.",
		},
	]);
	const block = entry?.model?.[0]?.role === "toolResult" ? entry.model[0].content[0] : undefined;
	if (block?.type !== "image") throw new Error("Missing fitted attachment");
	expect(dimensions(block)).toEqual([12, 6]);
});

test.each([null, { provider: "faux", modelId: "absent" }])(
	"a model removed during tool execution falls back to default image limits (%j)",
	async (model) => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const limits: unknown[] = [];
		const tool = defineTool({
			name: "capture",
			description: "Wait for a capture",
			parameters: Type.Object({}),
			async execute() {
				entered.resolve();
				await release.promise;
				return { output: [attachment()] };
			},
		});
		await using app = await open([tool], {
			async prepare(bytes, mimeType, selected) {
				limits.push(selected);
				return processor.prepare(bytes, mimeType, selected);
			},
		});
		app.provider.setResponses([fauxAssistantMessage([fauxToolCall("capture", {})], { stopReason: "toolUse" })]);
		const receipt = await app.conversation.submit({ type: "input", content: "Capture" }, context);
		try {
			await entered.promise;
			await app.conversation.configure({ model }, context);
		} finally {
			release.resolve();
		}
		expect(await receipt.wait(context)).toMatchObject({ status: "unanswered", reason: "no_model" });
		await app.runtime.waitForIdle(context);
		expect(limits).toEqual([{ maxWidth: 2000, maxHeight: 2000, maxBytes: 4.5 * 1024 * 1024 }]);
		const results = (await app.conversation.entries({}, 100, undefined, context)).items.filter(ToolResultEntry.is);
		expect(results).toHaveLength(1);
		const block = results[0]?.model?.[0]?.role === "toolResult" ? results[0].model[0].content[0] : undefined;
		if (block?.type !== "image") throw new Error("Missing committed image");
		expect(dimensions(block)).toEqual([48, 24]);
	},
);

test("SQLite reopen retains fitted bytes without applying a later model's smaller limit", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-image-reopen-"));
	const file = join(directory, "session.sqlite");
	let preparations = 0;
	const observed: ImageProcessor = {
		async prepare(bytes, mimeType, limits) {
			preparations++;
			return processor.prepare(bytes, mimeType, limits);
		},
	};
	try {
		const tool = defineTool({
			name: "capture",
			description: "Take one photograph",
			parameters: Type.Object({}),
			async execute() {
				return { output: [attachment()] };
			},
		});
		const app = await open([tool], observed, await openNodeSqliteStorage(file));
		let saved;
		try {
			const [entry] = await app.run("capture");
			saved = entry?.model?.[0];
		} finally {
			await app.runtime.close(context);
		}
		if (saved?.role !== "toolResult") throw new Error("Missing stored image result");
		app.provider.getModel().inputLimits = { images: { resize: { maxWidth: 6 } } };
		const reopened = await Runtime.open(
			await openNodeSqliteStorage(file),
			{
				models: app.models,
				registry: app.registry,
				settings: { compaction: { enabled: false } },
			},
			context,
		);
		try {
			const root = await reopened.root(context);
			expect((await root.context(context)).messages.find((m) => m.role === "toolResult")).toEqual(saved);
			app.provider.setResponses([
				(request) => {
					expect(request.messages.find((m) => m.role === "toolResult")).toEqual(saved);
					return fauxAssistantMessage("The saved photograph is available");
				},
			]);
			expect(
				await (await root.submit({ type: "input", content: "Inspect the saved photograph" }, context)).wait(context),
			).toMatchObject({ status: "done" });
			expect(preparations).toBe(1);
		} finally {
			await reopened.close(context);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
