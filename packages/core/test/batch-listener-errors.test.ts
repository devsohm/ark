import { expect, it } from "vitest";
import { Batch, type BatchError } from "../src/state/internal.ts";

it("reports listener failures through a discriminated error type", () => {
	const failure = new Error("listener failed"),
		errors: unknown[] = [];
	const record = (error: Extract<BatchError, { readonly kind: "listener_error" }>): void => {
		errors.push(error.error);
	};
	const batch = new Batch((error) => {
		if (error.kind === "listener_error") record(error);
	}, undefined);
	batch.reportListener(failure);
	expect(errors).toEqual([failure]);
});
