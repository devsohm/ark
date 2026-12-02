import type { ImagesFunction, ImagesOptions } from "../../types.ts";
import { sanitizeSurrogates } from "../../utils/sanitize-unicode.ts";
import { isRecord } from "../shared/classifier-shared.ts";
import { imageError, imageUsage, inlineImage, requestImages, responseError } from "./images-shared.ts";

export const generateImages: ImagesFunction<ImagesOptions> = async (model, context, options) =>
	requestImages(
		model,
		options,
		"images",
		() => {
			const text: string[] = [],
				references: { type: "image_url"; image_url: { url: string } }[] = [];
			for (const item of context.input) {
				if (item.type === "text") text.push(sanitizeSurrogates(item.text));
				else references.push({ type: "image_url", image_url: { url: `data:${item.mimeType};base64,${item.data}` } });
			}
			const prompt = text.join("\n\n").trim();
			if (!prompt) throw new Error("Image generation request requires a text prompt");
			return {
				model: model.id,
				prompt,
				response_format: "b64_json",
				...(options?.aspectRatio ? { aspect_ratio: options.aspectRatio } : {}),
				...(options?.size ? { resolution: options.size } : {}),
				...(references.length ? { input_references: references } : {}),
			};
		},
		(body, result) => {
			if (!isRecord(body)) return imageError(result, "Provider returned an unexpected response");
			const usage = imageUsage(body.usage, model, true);
			if (usage) result.usage = usage;
			const error = responseError(body.error);
			if (error) return imageError(result, error);
			if (!Array.isArray(body.data) || body.data.length === 0) return imageError(result, "Provider returned no images");
			const images: typeof result.output = [];
			for (const item of body.data) {
				if (!isRecord(item) || typeof item.b64_json !== "string" || !item.b64_json.length) continue;
				const image = inlineImage(item.b64_json);
				if (image) {
					images.push(image);
					continue;
				}
				const mimeType = typeof item.media_type === "string" ? item.media_type.trim() : "";
				if (!mimeType) return imageError(result, "Provider returned an image without a media type");
				images.push({ type: "image", mimeType, data: item.b64_json });
			}
			if (images.length === 0) return imageError(result, "Provider returned no inline image data");
			result.output = images;
		},
	);
