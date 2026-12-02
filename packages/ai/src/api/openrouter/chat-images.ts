import type { ImagesFunction, ImagesOptions } from "../../types.ts";
import { sanitizeSurrogates } from "../../utils/sanitize-unicode.ts";
import { readOpenRouterNativeFinishReason } from "../../utils/openrouter-finish-reason.ts";
import { isRecord } from "../shared/classifier-shared.ts";
import { imageError, imageUsage, inlineImage, requestImages, responseError } from "./images-shared.ts";

export const generateImages: ImagesFunction<ImagesOptions> = async (model, context, options) =>
	requestImages(
		model,
		options,
		"chat/completions",
		() => {
			const config = {
				...(options?.aspectRatio ? { aspect_ratio: options.aspectRatio } : {}),
				...(options?.size ? { image_size: options.size } : {}),
			};
			return {
				model: model.id,
				messages: [
					{
						role: "user",
						content: context.input.map((block) =>
							block.type === "text"
								? { type: "text", text: sanitizeSurrogates(block.text) }
								: { type: "image_url", image_url: { url: `data:${block.mimeType};base64,${block.data}` } },
						),
					},
				],
				stream: false,
				modalities: model.output.includes("text") ? ["image", "text"] : ["image"],
				...(Object.keys(config).length ? { image_config: config } : {}),
			};
		},
		(body, result) => {
			if (!isRecord(body)) return imageError(result, "Provider returned an unexpected response");
			if (typeof body.id === "string" && body.id.length) result.responseId = body.id;
			const usage = imageUsage(body.usage, model);
			if (usage) result.usage = usage;
			const choice = Array.isArray(body.choices) && isRecord(body.choices[0]) ? body.choices[0] : undefined;
			if (!choice) return imageError(result, responseError(body.error) ?? "Provider returned no choices");
			const error = responseError(choice.error) ?? responseError(body.error);
			if (error) return imageError(result, error);
			const finish = typeof choice.finish_reason === "string" ? choice.finish_reason : undefined;
			if (finish && finish !== "stop" && finish !== "end") {
				const native = readOpenRouterNativeFinishReason(choice);
				return imageError(
					result,
					`Provider finish_reason: ${finish}${native && native !== finish ? ` (native_finish_reason: ${native})` : ""}`,
				);
			}
			const message = isRecord(choice.message) ? choice.message : undefined;
			if (typeof message?.content === "string" && message.content.length)
				result.output.push({ type: "text", text: message.content });
			if (!Array.isArray(message?.images)) return;
			for (const image of message.images) {
				if (!isRecord(image)) continue;
				const url =
					typeof image.image_url === "string"
						? image.image_url
						: isRecord(image.image_url) && typeof image.image_url.url === "string"
							? image.image_url.url
							: undefined;
				if (url) {
					const inline = inlineImage(url);
					if (inline) result.output.push(inline);
				}
			}
		},
	);
