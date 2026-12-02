import { expect, test, vi } from "vitest";
import { stream } from "../src/api/mistral/conversations.ts";
import type { Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const model: Model<"mistral-conversations"> = {
	id: "transport-boundary",
	name: "Transport boundary",
	api: "mistral-conversations",
	provider: "mistral",
	baseUrl: "https://transport.invalid/proxy/",
	reasoning: false,
	input: ["text"],
	contextWindow: 10000,
	maxTokens: 1000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const context = normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 0 }] });
const answer = 'data: {"choices":[{"finish_reason":"stop","delta":{"content":"ready"}}]}\n\n';

test.each(["data:\n\n", "data: \t \r\n\r\n", "event: keepalive\n\n"])(
	"an empty SSE payload %j does not reach the raw-event callback",
	async (prefix) => {
		const observed: unknown[] = [];
		const result = await stream(model, context, {
			apiKey: "offline",
			fetch: async () => new Response(prefix + answer),
			onProviderStreamEvent: (event) => {
				observed.push(event);
			},
		}).result();
		expect(result).toMatchObject({ content: [{ type: "text", text: "ready" }], stopReason: "stop" });
		expect(observed).toEqual([{ choices: [{ finish_reason: "stop", delta: { content: "ready" } }] }]);
	},
);

test.each([
	["Busy", "Busy"],
	["", "Request failed with status 503"],
])("an empty HTTP error body retains its status and fallback message %j", async (statusText, message) => {
	const result = await stream(model, context, {
		apiKey: "offline",
		fetch: async () => new Response(" \n\t", { status: 503, statusText }),
	}).result();
	expect(result).toMatchObject({
		content: [],
		stopReason: "error",
		errorMessage: `Mistral API error (503): ${message}`,
	});
});

test.each([": keepalive", "data: [DONE]"])("an unterminated %j trailer leaves one complete answer", async (trailer) => {
	const response = stream(model, context, {
		apiKey: "offline",
		fetch: async () => new Response(answer + trailer),
	});
	const events: string[] = [];
	for await (const event of response) events.push(event.type);
	expect(await response.result()).toMatchObject({ content: [{ type: "text", text: "ready" }], stopReason: "stop" });
	expect(events).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
});

test("the default fetch sends the request through the model's base path", async () => {
	const request = vi.fn(async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
		expect(init?.method).toBe("POST");
		expect(new Headers(init?.headers).get("authorization")).toBe("Bearer offline");
		return new Response(answer);
	});
	vi.stubGlobal("fetch", request);
	try {
		const result = await stream(model, context, { apiKey: "offline" }).result();
		expect(result).toMatchObject({ content: [{ type: "text", text: "ready" }], stopReason: "stop" });
		expect(request).toHaveBeenCalledOnce();
		expect(String(request.mock.calls[0]![0])).toBe("https://transport.invalid/proxy/v1/chat/completions");
	} finally {
		vi.unstubAllGlobals();
	}
});

test.each([
	['"unknown"', 0],
	["1e400", 0],
	["-3", 0],
	["999", 10],
])("reported cached tokens %s stay within the prompt token count", async (cached, expected) => {
	const data = `data: {"usage":{"prompt_tokens":10,"completion_tokens":2,"num_cached_tokens":${cached}},"choices":[{"finish_reason":"stop","delta":{"content":"ready"}}]}\n\n`;
	const result = await stream(model, context, { apiKey: "offline", fetch: async () => new Response(data) }).result();
	expect(result).toMatchObject({
		stopReason: "stop",
		usage: { input: 10 - expected, output: 2, cacheRead: expected, cacheWrite: 0, totalTokens: 12 },
	});
});

test("a rejected raw-event observer keeps earlier output and emits one terminal error", async () => {
	const seen: string[] = [],
		events: string[] = [],
		failure = new Error("Observer failed");
	const response = stream(model, context, {
		apiKey: "offline",
		fetch: async () =>
			new Response(
				'data: {"id":"first","choices":[{"delta":{"content":"retained"}}]}\n\n' +
					'data: {"id":"next","choices":[{"finish_reason":"stop","delta":{"content":"discarded"}}]}\n\n',
			),
		onProviderStreamEvent: async (event) => {
			if (typeof event !== "object" || event === null || !("id" in event) || typeof event.id !== "string")
				throw new Error("Expected a provider response id");
			seen.push(event.id);
			if (event.id === "next") throw failure;
		},
	});
	for await (const event of response) events.push(event.type);
	expect(seen).toEqual(["first", "next"]);
	expect(events).toEqual(["start", "text_start", "text_delta", "error"]);
	expect(await response.result()).toMatchObject({
		responseId: "first",
		content: [{ type: "text", text: "retained" }],
		stopReason: "error",
		errorMessage: failure.message,
	});
});

test("a replacement JSON-object response format is forwarded without a JSON schema", async () => {
	const result = await stream(model, context, {
		apiKey: "offline",
		onPayload: () => ({
			model: model.id,
			stream: true,
			messages: [{ role: "user", content: "Return a JSON object" }],
			responseFormat: { type: "json_object" },
		}),
		fetch: async (_url, init) => {
			const body: unknown = JSON.parse(String(init?.body));
			expect(body).toEqual({
				model: model.id,
				stream: true,
				messages: [{ role: "user", content: "Return a JSON object" }],
				response_format: { type: "json_object" },
			});
			return new Response(answer);
		},
	}).result();
	expect(result).toMatchObject({ content: [{ type: "text", text: "ready" }], stopReason: "stop" });
});
