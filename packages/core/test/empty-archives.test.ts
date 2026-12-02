import { expect, it } from "vitest";
import { encodeJsonl } from "../src/store/jsonl.ts";

it("an empty archive produces no JSONL chunks", async () => {
	async function* empty() {}
	const chunks: Uint8Array[] = [];
	for await (const chunk of encodeJsonl(empty())) chunks.push(chunk);
	expect(chunks).toEqual([]);
});
