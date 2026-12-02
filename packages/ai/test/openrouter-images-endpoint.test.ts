import { expect, test } from "vitest";
import { generateImages } from "../src/images.ts";
import type { ImageModel } from "../src/types.ts";
import { buildOpenRouterCatalog } from "../catalog/sources/openrouter.ts";

const model: ImageModel<"openrouter-images"> = {
	type: "image",
	id: "drawing",
	name: "Drawing",
	provider: "openrouter",
	api: "openrouter-images",
	baseUrl: "https://images.invalid/v1/",
	input: ["text", "image"],
	output: ["image"],
	cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
};
const context = {
	input: [
		{ type: "text" as const, text: "  Draw a" },
		{ type: "image" as const, mimeType: "image/png", data: "AA==" },
		{ type: "text" as const, text: "square  " },
	],
};

test("the Images API keeps prompts, references, hooks and direct billing on its own endpoint", async () => {
	let request: unknown,
		url = "",
		observed = 0;
	const result = await generateImages(model, context, {
		apiKey: "fixture",
		aspectRatio: "1:1",
		size: "2K",
		sessionId: "agent-session",
		onPayload: (value) => ({ ...(value as object), custom: true }),
		onResponse: (response) => {
			observed = response.status;
		},
		fetch: async (input, init) => {
			url = String(input);
			request = JSON.parse(String(init?.body));
			return Response.json({
				data: [{ b64_json: "AA==", media_type: "image/png" }, { b64_json: "data:image/webp;base64,BB==" }],
				usage: { cost: 0.08, prompt_tokens: 10, completion_tokens: 20, total_tokens: 40 },
			});
		},
	});
	expect(url).toBe("https://images.invalid/v1/images");
	expect(request).toEqual({
		model: "drawing",
		prompt: "Draw a\n\nsquare",
		response_format: "b64_json",
		aspect_ratio: "1:1",
		resolution: "2K",
		input_references: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }],
		custom: true,
	});
	expect(observed).toBe(200);
	expect(result).toMatchObject({
		stopReason: "stop",
		output: [
			{ type: "image", data: "AA==", mimeType: "image/png" },
			{ type: "image", data: "BB==", mimeType: "image/webp" },
		],
		usage: { totalTokens: 40, cost: { total: 0.08, totalFromProvider: true } },
	});
});

test.each([
	[null, "Provider returned an unexpected response"],
	[{ data: [] }, "Provider returned no images"],
	[{ error: { code: 503 } }, "Provider error (503)"],
	[{ data: [null, { b64_json: "" }] }, "Provider returned no inline image data"],
	[{ data: [{ b64_json: "AA==" }] }, "Provider returned an image without a media type"],
])("the Images API refuses unusable response data without inventing a MIME type: %j", async (body, errorMessage) => {
	expect(
		await generateImages(model, context, { apiKey: "fixture", fetch: async () => Response.json(body) }),
	).toMatchObject({ stopReason: "error", output: [], errorMessage });
});

test("image generation requires a text prompt and defaults to no automatic retries", async () => {
	let calls = 0;
	const fetch: typeof globalThis.fetch = async () => {
		calls++;
		return Response.json({ error: { message: "busy" } }, { status: 503 });
	};
	expect(
		await generateImages(model, { input: [{ type: "text", text: "   " }] }, { apiKey: "fixture", fetch }),
	).toMatchObject({ stopReason: "error", errorMessage: "Image generation request requires a text prompt" });
	expect(calls).toBe(0);
	expect((await generateImages(model, context, { apiKey: "fixture", fetch })).stopReason).toBe("error");
	expect(calls).toBe(1);
});

test.each([
	[undefined, "openrouter-chat-images"],
	[["/api/v1/images"], "openrouter-images"],
	[["/api/v1/images", "/api/v1/chat/completions"], "openrouter-chat-images"],
])("catalogs choose the provider's supported image endpoint: %j", (endpoints, api) => {
	const catalog = buildOpenRouterCatalog(
		[],
		[{ id: "drawing", name: "Drawing", endpoints, architecture: { output_modalities: ["image"] } }],
		[],
	);
	expect(catalog.images[0]?.api).toBe(api);
});
