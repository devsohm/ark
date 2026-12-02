import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { catalogCall } from "../src/codemode/models.ts";
import { rankDocuments } from "../src/search.ts";

test("a malformed catalog call reports its argument shapes before model lookup", async () => {
	await expect(catalogCall("models.getModelOfType", [[1], []], createModels(), context)).rejects.toThrow(
		"expects three strings, got (an array, an empty array)",
	);
});

test("a catalog call without a positional argument list reports the missing model type", async () => {
	await expect(catalogCall("models.getModelsOfType", undefined, createModels(), context)).rejects.toThrow(
		"Unknown model type undefined",
	);
});

test("tool discovery ranks matching names when every description contains no searchable words", () => {
	const documents = [
		{ name: "read", text: "" },
		{ name: "files__read", text: "  \n" },
		{ name: "unrelated", text: "the and a" },
	];
	expect(rankDocuments("read", documents, 10)).toEqual(["read", "files__read"]);
	expect(rankDocuments("read", documents, 1)).toEqual(["read"]);
	expect(rankDocuments("missing", documents, 10)).toEqual([]);
});
