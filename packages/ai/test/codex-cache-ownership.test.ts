import { afterEach, expect, test, vi } from "vitest";
import {
	closeOpenAICodexWebSocketSessions,
	getOpenAICodexWebSocketDebugStats,
	resetOpenAICodexWebSocketDebugStats,
	stream,
} from "../src/api/openai/codex-responses.ts";
import type { Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const model: Model<"openai-codex-responses"> = {
	id: "cache-ownership",
	name: "Cache ownership",
	api: "openai-codex-responses",
	provider: "openai-codex",
	baseUrl: "https://provider.invalid",
	reasoning: false,
	input: ["text"],
	contextWindow: 10000,
	maxTokens: 1000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const apiKey = `a.${btoa(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "cache-account" } }))}.b`;
const context = normalizeContext({ messages: [{ role: "user", content: "Ready?", timestamp: 0 }] });

function transport(withState: boolean, failClose = false) {
	const sockets: Socket[] = [];
	class Socket extends EventTarget {
		readonly requests: unknown[] = [];
		closes = 0;
		constructor() {
			super();
			sockets.push(this);
			queueMicrotask(() => this.dispatchEvent(new Event("open")));
		}
		send(json: string) {
			this.requests.push(JSON.parse(json));
			queueMicrotask(() => {
				this.dispatchEvent(
					new MessageEvent("message", {
						data: JSON.stringify({
							type: "response.completed",
							response: { id: `response-${this.requests.length}`, status: "completed" },
						}),
					}),
				);
			});
		}
		close() {
			this.closes++;
			if (failClose) throw new Error("Transport is already gone");
		}
	}
	vi.stubGlobal(
		"WebSocket",
		withState
			? class extends Socket {
					readyState = "open";
				}
			: Socket,
	);
	return sockets;
}

afterEach(() => {
	closeOpenAICodexWebSocketSessions();
	resetOpenAICodexWebSocketDebugStats();
	vi.unstubAllGlobals();
});

test.each([false, true])("a custom socket with a nonnumeric ready state remains reusable (%s)", async (withState) => {
	const sockets = transport(withState);
	const options = { apiKey, env: {}, sessionId: "custom-ready-state", transport: "websocket" as const };
	for (let index = 0; index < 2; index++) {
		const result = await stream(model, context, options).result();
		expect(result).toMatchObject({ stopReason: "stop", content: [] });
	}
	expect(sockets).toHaveLength(1);
	expect(sockets[0]?.requests).toHaveLength(2);
	expect(sockets[0]?.closes).toBe(0);
	expect(getOpenAICodexWebSocketDebugStats(options.sessionId)).toMatchObject({
		requests: 2,
		connectionsCreated: 1,
		connectionsReused: 1,
	});
});

test("a busy session socket stays owned by its first request while a concurrent call uses another socket", async () => {
	const sockets = transport(false),
		entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	const options = { apiKey, env: {}, sessionId: "busy-cache", transport: "websocket-cached" as const };
	const first = stream(model, context, {
		...options,
		async onProviderStreamEvent() {
			entered.resolve();
			await release.promise;
		},
	}).result();
	try {
		await entered.promise;
		expect((await stream(model, context, options).result()).stopReason).toBe("stop");
		expect(sockets).toHaveLength(2);
		expect(sockets.map((socket) => socket.requests.length)).toEqual([1, 1]);
		expect(sockets.map((socket) => socket.closes)).toEqual([0, 1]);
	} finally {
		release.resolve();
		await first;
	}
	expect((await first).stopReason).toBe("stop");
	expect((await stream(model, context, options).result()).stopReason).toBe("stop");
	expect(sockets).toHaveLength(2);
	expect(sockets.map((socket) => socket.requests.length)).toEqual([2, 1]);
	expect(getOpenAICodexWebSocketDebugStats(options.sessionId)).toMatchObject({
		requests: 3,
		connectionsCreated: 2,
		connectionsReused: 1,
	});
});

test("session cleanup forgets a cached socket even when the external transport refuses close", async () => {
	const sockets = transport(false, true);
	const options = { apiKey, env: {}, sessionId: "failed-close", transport: "websocket" as const };
	expect((await stream(model, context, options).result()).stopReason).toBe("stop");
	expect(() => closeOpenAICodexWebSocketSessions(options.sessionId)).not.toThrow();
	expect(sockets[0]?.closes).toBe(1);
	expect((await stream(model, context, options).result()).stopReason).toBe("stop");
	expect(sockets).toHaveLength(2);
	expect(getOpenAICodexWebSocketDebugStats(options.sessionId)).toMatchObject({
		requests: 2,
		connectionsCreated: 2,
		connectionsReused: 0,
	});
});
