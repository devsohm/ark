import { SseDecoder } from "../../utils/sse.ts";
import { getIdentityHeaders } from "../../utils/identity.ts";
import type {
	AssistantMessage,
	AssistantMessageEvent,
	JsonObject,
	JsonValue,
	Model,
	SimpleStreamOptions,
	StreamFunction,
	ToolCall,
} from "../../types.ts";
import { appendAssistantMessageDiagnostic, createAssistantMessageDiagnostic } from "../../utils/diagnostics.ts";
import { AssistantMessageEventStream } from "../../utils/event-stream.ts";
import { headersToRecord, providerHeadersToRecord } from "../../utils/headers.ts";
import { ToolCallArgumentsStream } from "../../utils/streaming-json.ts";
import { getProviderEnvValue } from "../../utils/provider-env.ts";
import type { ArkMessagesOptions } from "../shared/options.ts";

export type { ArkMessagesOptions } from "../shared/options.ts";
export type ArkMessagesRewriteImpact = {
	policyId: string;
	policyVersion: number;
	changed: boolean;
	tokenCountChange: number;
	messageCountChange: number;
	systemPromptChanged: boolean;
};
export type ArkMessagesEvent =
	| { type: "start" }
	| { type: "text_start"; contentIndex: number }
	| { type: "thinking_start"; contentIndex: number }
	| { type: "text_delta"; contentIndex: number; delta: string }
	| { type: "thinking_delta"; contentIndex: number; delta: string }
	| { type: "toolcall_delta"; contentIndex: number; delta: string }
	| { type: "text_end"; contentIndex: number; content: string; contentSignature?: string }
	| { type: "thinking_end"; contentIndex: number; content: string; contentSignature?: string; redacted?: boolean }
	| { type: "toolcall_start"; contentIndex: number; id: string; toolName: string }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall }
	| {
			type: "done";
			reason: "stop" | "length" | "toolUse";
			usage: AssistantMessage["usage"];
			responseId?: string;
			responseModel?: string;
			providerThinkingLevel?: string;
			rewrite?: ArkMessagesRewriteImpact;
	  }
	| {
			type: "error";
			reason: "error" | "aborted";
			usage: AssistantMessage["usage"];
			errorMessage?: string;
			responseId?: string;
			responseModel?: string;
			providerThinkingLevel?: string;
			rewrite?: ArkMessagesRewriteImpact;
	  };
export class ArkMessagesResponseError extends Error {
	code?: string;
	readonly diagnosticDetails: JsonObject;
	constructor(message: string, code: string | undefined, details: JsonObject) {
		super(message);
		this.name = "ArkMessagesResponseError";
		this.code = code;
		this.diagnosticDetails = details;
	}
}
function empty(
	model: Model<"ark-messages">,
	failure?: { reason: "error" | "aborted"; message: string },
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: failure?.reason ?? "pending",
		...(failure ? { errorMessage: failure.message } : {}),
		timestamp: Date.now(),
	};
}
function failure(model: Model<"ark-messages">, url: URL, response: Response, body: string): ArkMessagesResponseError {
	let details: Record<string, JsonValue> | undefined;
	try {
		const value = JSON.parse(body);
		if (value?.error && typeof value.error === "object" && !Array.isArray(value.error)) details = value.error;
	} catch {}
	const code = typeof details?.code === "string" ? details.code : undefined;
	return new ArkMessagesResponseError(
		`${response.status} ${response.statusText}: ${typeof details?.message === "string" ? details.message : body}${code ? ` (${code})` : ""}`,
		code,
		{
			version: 1,
			provider: model.provider,
			model: model.id,
			url: String(url),
			status: response.status,
			statusText: response.statusText,
			...(details ? { error: details } : { body: body.length > 8192 ? `${body.slice(0, 8192)}…` : body }),
			timestampMs: Date.now(),
		},
	);
}
function converter(model: Model<"ark-messages">): (event: ArkMessagesEvent) => AssistantMessageEvent {
	const partial = empty(model),
		argumentsByIndex = new Map<number, ToolCallArgumentsStream>();
	return (event) => {
		if ("contentIndex" in event) {
			// Validate wire indexes before they can touch array prototypes or create sparse blocks.
			const index: unknown = event.contentIndex;
			const count = partial.content.length;
			if (
				typeof index !== "number" ||
				!Number.isInteger(index) ||
				index < 0 ||
				index >= count + (event.type.endsWith("_start") ? 1 : 0)
			)
				throw new Error(`Invalid contentIndex ${JSON.stringify(index)} in ark-messages ${event.type} event`);
		}
		switch (event.type) {
			case "done":
			case "error": {
				Object.assign(partial, {
					stopReason: event.reason,
					usage: event.usage,
					...(event.type === "error" ? { errorMessage: event.errorMessage } : {}),
					responseId: event.responseId,
				});
				if (event.responseModel !== undefined) partial.responseModel = event.responseModel;
				if (event.providerThinkingLevel !== undefined) partial.providerThinkingLevel = event.providerThinkingLevel;
				if (event.rewrite)
					appendAssistantMessageDiagnostic(partial, {
						type: "ark_messages_rewrite",
						timestamp: Date.now(),
						details: { ...event.rewrite },
					});
				return event.type === "done"
					? { type: "done", reason: event.reason, message: partial }
					: { type: "error", reason: event.reason, error: partial };
			}
			case "start":
				break;
			case "text_start":
				partial.content[event.contentIndex] = { type: "text", text: "" };
				break;
			case "thinking_start":
				partial.content[event.contentIndex] = { type: "thinking", thinking: "" };
				break;
			case "text_delta":
				(partial.content[event.contentIndex] as { text: string }).text += event.delta;
				break;
			case "thinking_delta":
				(partial.content[event.contentIndex] as { thinking: string }).thinking += event.delta;
				break;
			case "text_end":
				Object.assign(partial.content[event.contentIndex]!, {
					text: event.content,
					textSignature: event.contentSignature,
				});
				break;
			case "thinking_end":
				Object.assign(partial.content[event.contentIndex]!, {
					thinking: event.content,
					thinkingSignature: event.contentSignature,
					redacted: event.redacted,
				});
				break;
			case "toolcall_start":
				partial.content[event.contentIndex] = { type: "toolCall", id: event.id, name: event.toolName, arguments: {} };
				argumentsByIndex.set(event.contentIndex, new ToolCallArgumentsStream());
				break;
			case "toolcall_delta": {
				const argumentsStream = argumentsByIndex.get(event.contentIndex);
				if (argumentsStream !== undefined)
					(partial.content[event.contentIndex] as ToolCall).arguments = argumentsStream.append(event.delta);
				break;
			}
			case "toolcall_end": {
				const call = partial.content[event.contentIndex] as ToolCall;
				Object.assign(call, event.toolCall);
				argumentsByIndex.delete(event.contentIndex);
				return { type: "toolcall_end", contentIndex: event.contentIndex, toolCall: call, partial };
			}
		}
		return { ...event, partial } as AssistantMessageEvent;
	};
}
async function* wireEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ArkMessagesEvent> {
	const reader = body.getReader(),
		decoder = new SseDecoder();
	try {
		for (;;) {
			const next = await reader.read();
			for (const frame of next.done ? decoder.end() : decoder.push(next.value)) {
				const data = frame.data.trim();
				if (data && data !== "[DONE]") {
					const event = JSON.parse(data) as ArkMessagesEvent | null;
					if (event) yield event;
				}
			}
			if (next.done) return;
		}
	} finally {
		reader.releaseLock();
	}
}
export const stream: StreamFunction<"ark-messages", ArkMessagesOptions> = (model, context, options = {}) => {
	const output = new AssistantMessageEventStream(),
		convert = converter(model);
	void (async () => {
		try {
			const apiKey = options.apiKey;
			if (!apiKey) throw new Error(`No API key provided for provider "${model.provider}"`);
			const url = new URL(`${model.baseUrl.replace(/\/+$/u, "")}/messages`);
			if (options.debug) url.searchParams.set("debug", "1");
			let payload: unknown = {
				model: model.id,
				context,
				options: {
					temperature: options.temperature,
					maxTokens: options.maxTokens,
					reasoning: options.reasoning,
					cacheRetention:
						options.cacheRetention ??
						(getProviderEnvValue("ARK_CACHE_RETENTION", options.env) === "long" ? "long" : undefined),
					sessionId: options.sessionId,
					toolChoice: options.toolChoice,
				},
			};
			const replacement = await options.onPayload?.(payload, model);
			if (replacement !== undefined) payload = replacement;
			const response = await (options.fetch ?? globalThis.fetch)(url, {
				method: "POST",
				headers: providerHeadersToRecord(
					getIdentityHeaders(model, options.identity),
					{
						authorization: `Bearer ${apiKey}`,
						accept: "text/event-stream",
						"content-type": "application/json",
					},
					options.headers,
				),
				body: JSON.stringify(payload),
				signal: options.signal,
			});
			await options.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);
			if (!response.ok) throw failure(model, url, response, await response.text());
			if (!response.body) throw new Error(`${model.provider} response has no body`);
			for await (const raw of wireEvents(response.body)) {
				await options.onProviderStreamEvent?.(raw, model);
				const event = convert(raw);
				output.push(event);
				if (event.type === "done" || event.type === "error") return;
			}
			throw new Error(`${model.provider} stream ended without a terminal event`);
		} catch (error) {
			const reason = options.signal?.aborted ? "aborted" : "error";
			const failed = empty(model, { reason, message: error instanceof Error ? error.message : String(error) });
			if (reason !== "aborted" && error instanceof ArkMessagesResponseError)
				appendAssistantMessageDiagnostic(
					failed,
					createAssistantMessageDiagnostic("ark_messages_response_failure", error, error.diagnosticDetails),
				);
			output.push({ type: "error", reason, error: failed });
		} finally {
			output.end();
		}
	})();
	return output;
};
export const streamSimple: StreamFunction<"ark-messages", SimpleStreamOptions> = (model, context, options) =>
	stream(model, context, {
		...options,
		reasoning: options?.reasoning,
		toolChoice: options?.toolChoice,
		debug: (options as ArkMessagesOptions | undefined)?.debug,
	});
