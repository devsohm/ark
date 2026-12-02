import type { ImageContent, TextContent } from "@ark/ai";
import { errorMessage } from "../errors.ts";
import { AgentDoc } from "../agents/settings.ts";
import { defineExtension, hook } from "../extensions/definitions.ts";
import { ToolTask } from "../agents/tool-execution.ts";
import type { Extension } from "../runtime-types.ts";
import { detectSupportedImageMimeType } from "../tools/image.ts";
import {
	fromBase64,
	imageLimits,
	preparedNotes,
	type ImageLimits,
	type ImageProcessor,
	type PreparedImage,
} from "../tools/image-processor.ts";

export type FittedImage =
	| { readonly kind: "fitted"; readonly image: ImageContent; readonly notes: readonly string[] }
	| { readonly kind: "omitted"; readonly note: string };
export type FittedImages =
	| { readonly kind: "unchanged" }
	| {
			readonly kind: "fitted";
			readonly content: (TextContent | ImageContent)[];
			readonly notes: readonly string[];
	  };

function omittedImage(mimeType: string, failure?: string): FittedImage {
	const detail = failure === undefined ? "" : ": " + failure;
	return {
		kind: "omitted",
		note: "An image (" + mimeType + ") cannot be prepared for the model and was left out" + detail + ".",
	};
}

// Fit before committing an attachment. Rewriting it during replay would change
// previously stored requests and the provider's cache prefix.
export async function fitImage(
	bytes: Uint8Array,
	mimeType: string,
	limits: ImageLimits,
	processor: ImageProcessor,
): Promise<FittedImage> {
	let prepared: PreparedImage | undefined;
	try {
		const detected = detectSupportedImageMimeType(bytes);
		prepared = await processor.prepare(bytes, detected ?? mimeType, limits);
	} catch (failure) {
		return omittedImage(mimeType, errorMessage(failure));
	}
	if (prepared === undefined) return omittedImage(mimeType);
	return {
		kind: "fitted",
		image: { type: "image", data: prepared.data, mimeType: prepared.mimeType },
		notes: preparedNotes(prepared),
	};
}

async function fitBlock(image: ImageContent, limits: ImageLimits, processor: ImageProcessor): Promise<FittedImage> {
	let decoded: Uint8Array;
	try {
		decoded = fromBase64(image.data);
	} catch (failure) {
		return omittedImage(image.mimeType, errorMessage(failure));
	}
	return fitImage(decoded, image.mimeType, limits, processor);
}

export async function fitImages(
	content: readonly (TextContent | ImageContent)[],
	limits: ImageLimits,
	processor: ImageProcessor,
): Promise<FittedImages> {
	const output: (TextContent | ImageContent)[] = [];
	const notes: string[] = [];
	let changed = false;
	for (const block of content) {
		if (block.type === "text") {
			output.push(block);
			continue;
		}
		const result = await fitBlock(block, limits, processor);
		switch (result.kind) {
			case "omitted":
				changed = true;
				notes.push(result.note);
				break;
			case "fitted":
				if (result.image.data === block.data && result.image.mimeType === block.mimeType) {
					output.push(block);
				} else {
					output.push(result.image);
					notes.push(...result.notes);
					changed = true;
				}
				break;
		}
	}
	return changed ? { kind: "fitted", content: output, notes } : { kind: "unchanged" };
}

export function createFitImagesExtension(processor: ImageProcessor): Extension {
	return defineExtension({
		name: "fit-images",
		hooks: [
			hook(ToolTask, {
				async afterTool(call, result, api, context) {
					if (call.parent !== undefined || !result.output?.some((block) => block.type === "image")) return undefined;
					const agent = await api.snapshot(AgentDoc, api.conversationId, context);
					const selected = agent?.model;
					const model = selected && api.models.getModel(selected.provider, selected.modelId);
					const fitted = await fitImages(result.output, imageLimits(model), processor);
					if (fitted.kind === "unchanged") return undefined;
					if (!fitted.notes.length) return { ...result, output: fitted.content };
					return {
						...result,
						output: fitted.content,
						diagnostics: [
							...(result.diagnostics ?? []),
							{ severity: "info", code: "image", message: fitted.notes.join(" ") },
						],
					};
				},
			}),
		],
	});
}
