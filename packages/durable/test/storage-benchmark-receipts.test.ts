import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { seedStorageBenchmark } from "../src/conformance/index.ts";
import { MemoryStorage } from "../src/storage/memory.ts";

test("benchmark seeding refuses a storage driver that stores writes without delivering commit receipts", async () => {
	class Receiptless extends MemoryStorage {
		override commit(...[batches, _receive, ctx]: Parameters<MemoryStorage["commit"]>) {
			return super.commit(batches, () => {}, ctx);
		}
	}
	const storage = new Receiptless();
	try {
		await expect(
			seedStorageBenchmark(storage, { name: "receiptless", entryCount: 1, taskCount: 0, documentCount: 1 }),
		).rejects.toThrow("Benchmark history seed produced no commits");
	} finally {
		await storage.close(context);
	}
});
