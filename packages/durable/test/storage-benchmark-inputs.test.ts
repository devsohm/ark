import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { MemoryStorage } from "../src/storage/memory.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import { STORAGE_READ_BENCHMARKS, seedStorageBenchmark } from "../src/conformance/index.ts";
import { ROOT_CONVERSATION_ID } from "../src/types.ts";

test.each([
	{ entryCount: 0, documentCount: 1, missing: "entries" },
	{ entryCount: 1, documentCount: 0, missing: "documents" },
])("storage benchmark seeding rejects a scale without $missing", async ({ entryCount, documentCount, missing }) => {
	const storage = new MemoryStorage();
	try {
		await expect(
			seedStorageBenchmark(storage, { name: "incomplete", entryCount, taskCount: 0, documentCount }),
		).rejects.toThrow(`Benchmark scale must create ${missing}`);
	} finally {
		await storage.close(context);
	}
});

test("read scenarios distinguish missing records from a successfully seeded dataset", async () => {
	const seeded = new MemoryStorage(),
		empty = new MemoryStorage();
	try {
		const dataset = await seedStorageBenchmark(seeded, {
			name: "record-presence",
			entryCount: 1,
			taskCount: 0,
			documentCount: 1,
		});
		await commitWrites(
			empty,
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
				{ type: "conversation", value: { id: dataset.deepestConversationId } },
			],
			context,
		);
		for (const scenario of STORAGE_READ_BENCHMARKS) {
			if (scenario.name.includes("scan")) continue;
			expect(await scenario.run(seeded, dataset), scenario.name).toBe(scenario.expected(dataset));
			const absent = await scenario.run(empty, dataset);
			expect(absent, scenario.name).not.toBe(scenario.expected(dataset));
			if (scenario.name.includes("replay") || scenario.name.includes("historical")) expect(absent).toBeNaN();
			else expect(absent).toBe(-1);
		}
	} finally {
		await seeded.close(context);
		await empty.close(context);
	}
});

test("default storage seeding creates the documented records and a reusable historical dataset", async () => {
	const storage = new MemoryStorage();
	try {
		const data = await seedStorageBenchmark(storage);
		const entries = await storage.scanEntries(
			{ conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
			2000,
			undefined,
			context,
		);
		const tasks = await storage.scanTasks({}, 1000, undefined, context);
		const documents = await storage.scanDocuments(
			{ scope: { kind: "session" }, at: "current" },
			1000,
			undefined,
			context,
		);
		expect(entries.items).toHaveLength(1000);
		expect(tasks.items).toHaveLength(300);
		expect(documents.items).toHaveLength(300);
		expect(data.exactDocumentKey).toBe("key-299");
		expect(data.firstEntryId).toBe(entries.items[0]?.id);
		expect(documents.items.some((row) => row.id === data.exactDocumentId)).toBe(true);
		expect(data.recentAt).toBeGreaterThan(data.ancientAt);
	} finally {
		await storage.close(context);
	}
});
