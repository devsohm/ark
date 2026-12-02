import type { ProviderImages } from "../../types.ts";

export function arkImageApi(): ProviderImages {
	return {
		async generateImages(model, context, options) {
			return (await import("./image.ts")).generateImages(model, context, options);
		},
	};
}
