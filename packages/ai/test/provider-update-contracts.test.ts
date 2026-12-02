import { connect } from "node:net";
import { once } from "node:events";
import { expect, test } from "vitest";
import { fauxAssistantMessage } from "../src/providers/faux.ts";
import { isRetryableAssistantError } from "../src/utils/retry.ts";
import { isContextOverflow } from "../src/utils/overflow.ts";
import { flagOpenRouterEmptyStop } from "../src/utils/openrouter-finish-reason.ts";
import { startOAuthCallbackServer } from "../src/auth/oauth/callback-server.ts";

test("retry and overflow classification distinguishes transient provider failures from input limits", () => {
	for (const errorMessage of [
		"Throttling error: Too many tokens",
		"upstream_error: upstream SSE stream failed",
		"Provider stopped with: MALFORMED_RESPONSE",
	])
		expect(isRetryableAssistantError(fauxAssistantMessage([], { stopReason: "error", errorMessage }))).toBe(true);
	expect(
		isContextOverflow(
			fauxAssistantMessage([], { stopReason: "error", errorMessage: "Throttling error: Too many tokens" }),
		),
	).toBe(false);
	expect(
		isContextOverflow(
			fauxAssistantMessage([], {
				stopReason: "error",
				errorMessage: "400: Upstream request failed: decoded body exceeds 50331648 bytes",
			}),
		),
	).toBe(true);
});

test("only an empty malformed-response stop is promoted to a retryable OpenRouter failure", () => {
	for (const native of ["OTHER", "unknown", "insufficient_system_resource", "MALFORMED_RESPONSE"]) {
		const message = fauxAssistantMessage([], { stopReason: "stop" });
		flagOpenRouterEmptyStop(message, native);
		expect(message.stopReason).toBe(native === "MALFORMED_RESPONSE" ? "error" : "stop");
	}
});

test("closing a callback listener closes a browser preconnect that has sent no request", async () => {
	const server = await startOAuthCallbackServer({
		providerName: "Local test",
		host: "127.0.0.1",
		port: 0,
		path: "/callback",
		complete: async (code) => code,
	});
	const socket = connect(Number(new URL(server.redirectUri).port), "127.0.0.1");
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await once(socket, "connect");
		await new Promise<void>((resolve) => setImmediate(resolve));
		const closed = once(socket, "close").then(() => true);
		server.close();
		expect(
			await Promise.race([
				closed,
				new Promise<boolean>((resolve) => {
					timer = setTimeout(() => resolve(false), 200);
				}),
			]),
		).toBe(true);
	} finally {
		clearTimeout(timer);
		socket.destroy();
		server.close();
	}
});
