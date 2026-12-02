import type { AssistantImages, ImageApi, ImageContent, ImageModel, ImagesOptions, Usage } from "../../types.ts";
import { calculateCost } from "../../model-registry.ts";
import { classifierJson } from "../../internal/classifier-request.ts";
import { formatProviderError, normalizeProviderError } from "../../utils/error-body.ts";
import { applyOpenRouterReportedCost } from "../../utils/openrouter-cost.ts";
import { isRecord } from "../shared/classifier-shared.ts";

export function imageError(result: AssistantImages, message: string): void {
	result.stopReason = "error";
	result.errorMessage = message;
}
export function responseError(value: unknown): string | undefined {
	if (!isRecord(value)) return undefined;
	if (typeof value.message === "string" && value.message.trim()) return value.message.trim();
	const code = typeof value.code === "string" || typeof value.code === "number" ? String(value.code).trim() : "";
	return code ? `Provider error (${code})` : undefined;
}
export function inlineImage(url: string): ImageContent | undefined {
	const parts = /^data:([^;]+);base64,(.+)$/.exec(url);
	return parts ? { type: "image", mimeType: parts[1], data: parts[2] } : undefined;
}
const count = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
export function imageUsage(value: unknown, model: ImageModel<ImageApi>, directCost = false): Usage | undefined {
	if (!isRecord(value)) return undefined;
	const prompt = isRecord(value.prompt_tokens_details) ? value.prompt_tokens_details : {};
	const completion = isRecord(value.completion_tokens_details) ? value.completion_tokens_details : {};
	const cacheWrite = count(prompt.cache_write_tokens),
		cached = count(prompt.cached_tokens);
	const cacheRead = cacheWrite > 0 ? Math.max(0, cached - cacheWrite) : cached;
	const input = Math.max(0, count(value.prompt_tokens) - cacheRead - cacheWrite),
		output = count(value.completion_tokens);
	const usage: Usage = {
		input,
		output,
		cacheRead,
		cacheWrite,
		reasoning: count(completion.reasoning_tokens),
		...(typeof completion.image_tokens === "number" &&
		Number.isFinite(completion.image_tokens) &&
		completion.image_tokens >= 0
			? { imageOutput: completion.image_tokens }
			: {}),
		totalTokens: Math.max(input + output + cacheRead + cacheWrite, count(value.total_tokens)),
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	calculateCost(model, usage);
	if (typeof value.is_byok === "boolean") applyOpenRouterReportedCost(usage, value);
	else if (directCost && typeof value.cost === "number" && Number.isFinite(value.cost) && value.cost >= 0) {
		usage.cost.total = value.cost;
		usage.cost.totalFromProvider = true;
	}
	return usage;
}
export async function requestImages(
	model: ImageModel<ImageApi>,
	options: ImagesOptions | undefined,
	endpoint: string,
	payload: () => unknown,
	read: (body: unknown, result: AssistantImages) => void,
): Promise<AssistantImages> {
	const result: AssistantImages = {
		api: model.api,
		provider: model.provider,
		model: model.id,
		output: [],
		stopReason: "stop",
		timestamp: Date.now(),
	};
	try {
		const body = payload();
		const requestOptions = { ...options, maxRetries: options?.maxRetries ?? 0 };
		if (!requestOptions.apiKey) throw new Error(`No API key for provider: ${model.provider}`);
		const response = await classifierJson({
			label: "OpenRouter Images",
			url: new URL(endpoint, `${model.baseUrl.replace(/\/+$/u, "")}/`),
			model,
			body,
			options: requestOptions,
			observe: true,
		});
		read(response, result);
	} catch (error) {
		result.stopReason = options?.signal?.aborted ? "aborted" : "error";
		result.errorMessage = formatProviderError(normalizeProviderError(error));
	}
	return result;
}
