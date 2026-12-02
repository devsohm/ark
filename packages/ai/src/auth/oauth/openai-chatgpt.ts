import { randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { getProviderEnvValue } from "../../utils/provider-env.ts";
import { oauthErrorHtml, oauthSuccessHtml } from "../../utils/oauth-page.ts";
import type { OAuthAuth, OAuthCredential, ProviderAuthInteraction, LoginOptions } from "../types.ts";
import { generatePKCE } from "./pkce.ts";

const redirect = "http://127.0.0.1:1455/auth/callback";
const resource = "https://api.openai.com/v1";
const directScope = "chatgpt.tokens.use.direct";
const scopes = `openid profile email offline_access resource.invoke ${directScope}`;
const tokenSchema = Type.Object({
	access_token: Type.String({ pattern: "\\S" }),
	refresh_token: Type.String({ pattern: "\\S" }),
	scope: Type.String({ pattern: "\\S" }),
	expires_in: Type.Number({ exclusiveMinimum: 0 }),
	id_token: Type.Optional(Type.String()),
});
const clientSchema = Type.String({ pattern: "\\S" });
type Registration = { code: string; client: string };

function clientId(value: unknown): string {
	if (!Value.Check(clientSchema, value))
		throw new Error("OpenAI OAuth registration callback did not contain an issued client ID");
	return value.trim();
}

async function tokens(
	body: URLSearchParams,
	signal: AbortSignal,
	id: string,
	initial: boolean,
): Promise<OAuthCredential> {
	const response = await fetch("https://auth.openai.com/api/accounts/oauth/token", {
		method: "POST",
		headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
		body,
		signal,
	});
	if (!response.ok) {
		const message = await response.text().catch(() => "");
		throw new Error(`OpenAI OAuth token request failed (${response.status}): ${message || response.statusText}`);
	}
	const data: unknown = await response.json();
	if (!Value.Check(tokenSchema, data)) {
		const error = [...Value.Errors(tokenSchema, data)][0];
		const field =
			error?.keyword === "required" && Array.isArray(error.params.requiredProperties)
				? String(error.params.requiredProperties[0])
				: error?.instancePath.split("/").at(-1) || "payload";
		throw new Error(`OpenAI OAuth token response has invalid ${field}`);
	}
	if (initial && !data.id_token?.trim()) throw new Error("OpenAI OAuth token response did not contain an ID token");
	const granted = data.scope.trim().split(/\s+/);
	if (!granted.includes(directScope)) throw new Error(`OpenAI OAuth grant did not include ${directScope}`);
	return {
		type: "oauth",
		access: data.access_token,
		refresh: data.refresh_token,
		expires: Date.now() + data.expires_in * 1000 - 180_000,
		clientId: id,
		scopes: granted,
	};
}

function registration(parameters: URLSearchParams, expectedState: string): Registration {
	const code = parameters.get("code"),
		state = parameters.get("state");
	if (!code) throw new Error("Missing authorization code");
	if (!state) throw new Error("Missing OAuth state");
	if (state !== expectedState) throw new Error("OAuth state mismatch");
	return { code, client: clientId(parameters.get("client_id")) };
}

function readRedirect(input: string, expectedState: string): Registration {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		throw new Error("Paste the full callback URL from the browser");
	}
	if (url.origin !== new URL(redirect).origin || url.pathname !== "/auth/callback")
		throw new Error(`The pasted callback URL must start with ${redirect}`);
	const error = url.searchParams.get("error");
	if (error) throw new Error(`ChatGPT authorization failed: ${error}`);
	return registration(url.searchParams, expectedState);
}

async function listenForRegistration(state: string) {
	const result = Promise.withResolvers<Registration>();
	void result.promise.catch(() => {});
	const send = (response: ServerResponse, status: number, html: string) => {
		response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
		response.end(html);
	};
	const server = createServer((request, response) => {
		try {
			const url = new URL(request.url!, redirect);
			if (url.pathname !== "/auth/callback") return send(response, 404, oauthErrorHtml("Callback route not found."));
			const error = url.searchParams.get("error");
			// Provider rejections need no state or authorization code.
			if (error) {
				send(response, 400, oauthErrorHtml("ChatGPT was not connected.", error));
				result.reject(new Error(`ChatGPT authorization failed: ${error}`));
				return;
			}
			let value: Registration;
			try {
				value = registration(url.searchParams, state);
			} catch (error) {
				return send(response, 400, oauthErrorHtml((error as Error).message));
			}
			send(response, 200, oauthSuccessHtml("ChatGPT authentication completed. You can close this window."));
			result.resolve(value);
		} catch {
			send(response, 500, oauthErrorHtml("Could not process the callback."));
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(1455, getProviderEnvValue("ARK_OAUTH_CALLBACK_HOST") || "127.0.0.1", () => {
			server.off("error", reject);
			server.on("error", result.reject);
			resolve();
		});
	});
	return {
		result: result.promise,
		close() {
			server.close();
			server.closeAllConnections();
		},
	};
}

async function login(interaction: ProviderAuthInteraction, options?: LoginOptions): Promise<OAuthCredential> {
	const device = options?.getDeviceId?.();
	if (!device || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(device))
		throw new Error("Sign in with ChatGPT requires a device ID (UUID) for this installation");
	const { verifier, challenge } = await generatePKCE();
	const state = randomBytes(32).toString("base64url");
	const callback = await listenForRegistration(state).catch((error: unknown) => {
		if (error instanceof Error && "code" in error && error.code === "EADDRINUSE")
			throw new Error("OpenAI OAuth callback port 1455 is in use; close the other login and try again.");
		throw error;
	});
	const manual = new AbortController();
	try {
		const url = new URL("https://auth.openai.com/api/accounts/authorize");
		url.search = new URLSearchParams({
			client_id: "dynamic_agent_client",
			agent_name_hint: options?.agentName ?? "Ark",
			ext_agent_host_id: `urn:uuid:${device.toLowerCase()}`,
			response_type: "code",
			redirect_uri: redirect,
			resource,
			scope: scopes,
			state,
			code_challenge: challenge,
			code_challenge_method: "S256",
			nonce: randomBytes(32).toString("base64url"),
		}).toString();
		interaction.notify({
			type: "auth_url",
			url: url.toString(),
			instructions: "Sign in in your browser, then return to Ark. You can also paste the final redirect URL.",
		});
		const pasted = interaction
			.prompt({
				type: "manual_code",
				message: "Paste the final redirect URL, or complete the browser callback:",
				placeholder: redirect,
				signal: AbortSignal.any([manual.signal, interaction.signal]),
			})
			.then((input) => readRedirect(input, state));
		const result = await Promise.race([callback.result, pasted]);
		interaction.notify({ type: "progress", message: "Connecting the ChatGPT subscription..." });
		return await tokens(
			new URLSearchParams({
				grant_type: "authorization_code",
				client_id: result.client,
				code: result.code,
				code_verifier: verifier,
				redirect_uri: redirect,
				resource,
			}),
			interaction.signal,
			result.client,
			true,
		);
	} catch (error) {
		if (interaction.signal.aborted) throw new Error("Login cancelled");
		throw error;
	} finally {
		manual.abort();
		callback.close();
	}
}

export const openaiChatGPTOAuth: OAuthAuth = {
	name: "OpenAI (ChatGPT subscription)",
	isSubscription: true,
	loginLabel: "Sign in with ChatGPT",
	login,
	async refresh(credential, signal) {
		if (!Value.Check(clientSchema, credential.clientId))
			throw new Error("Stored OpenAI OAuth credential does not contain an issued client ID; reconnect ChatGPT");
		return tokens(
			new URLSearchParams({
				grant_type: "refresh_token",
				client_id: credential.clientId,
				refresh_token: credential.refresh,
				resource,
			}),
			signal,
			credential.clientId,
			false,
		);
	},
	async toAuth(credential) {
		return { apiKey: credential.access };
	},
};
