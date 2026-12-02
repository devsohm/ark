import { afterEach, expect, test, vi } from "vitest";
import { generateImages as chat } from "../src/api/openrouter/chat-images.ts";
import { openrouterImagesApi } from "../src/api/openrouter/images.lazy.ts";
import type { ImageModel } from "../src/types.ts";

const model: ImageModel<"openrouter-images"> = {
	type: "image",
	api: "openrouter-images",
	provider: "openrouter",
	id: "boundary",
	name: "Boundary",
	baseUrl: "https://provider.invalid/v1",
	input: ["text"],
	output: ["image"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
afterEach(() => {
	vi.doUnmock("../src/api/openrouter/chat-images.ts");
	vi.resetModules();
});

test.each([
	null,
	{ error: { code: {} } },
	{ error: { code: "" } },
	{ choices: [{ message: { images: [null, 3, { image_url: "data:image/png;base64,AA==" }] }, finish_reason: "stop" }] },
])("chat image responses validate malformed roots and individual images: %j", async (body) => {
	const result = await chat(
		{ ...model, api: "openrouter-chat-images" },
		{ input: [] },
		{ apiKey: "fixture", fetch: async () => Response.json(body) },
	);
	if (body && "choices" in body)
		expect(result).toMatchObject({
			stopReason: "stop",
			output: [{ type: "image", data: "AA==", mimeType: "image/png" }],
		});
	else expect(result.stopReason).toBe("error");
});

test("the lazy Images adapter sends text-only prompts without an input reference list", async () => {
	const result = await openrouterImagesApi().generateImages(
		model,
		{ input: [{ type: "text", text: "draw" }] },
		{
			apiKey: "fixture",
			fetch: async (_url, init) => {
				expect(JSON.parse(String(init?.body))).not.toHaveProperty("input_references");
				return Response.json({ data: [{ b64_json: "AA==", media_type: "image/png" }] });
			},
		},
	);
	expect(result.stopReason).toBe("stop");
});

test.each([new Error("adapter could not load"), "adapter refused"])(
	"a built-in chat adapter contains a loader or adapter failure: %j",
	async (failure) => {
		vi.resetModules();
		vi.doMock("../src/api/openrouter/chat-images.ts", () => ({
			generateImages: async () => {
				throw failure;
			},
		}));
		const { generateChatImagesOpenRouter } = await import("../src/providers/images/register-builtins.ts");
		const result = await generateChatImagesOpenRouter({ ...model, api: "openrouter-chat-images" }, { input: [] }, {});
		expect(result).toMatchObject({
			stopReason: "error",
			output: [],
			errorMessage: failure instanceof Error ? failure.message : failure,
		});
	},
);
