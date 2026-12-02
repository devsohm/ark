import { BACKGROUND_CONTEXT as context, type Context } from "@ark/core/context";
import type { JsonValue } from "@ark/core/json";
import { expect, test } from "vitest";
import { createExpectAssertions, createStorageConformance } from "../src/conformance/index.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import type { ConversationId, EntryId } from "../src/types.ts";

type StoredEntry = Awaited<ReturnType<MemoryStorage["entry"]>>;

test.each<{ data: JsonValue | undefined }>([{ data: undefined }, { data: null }, { data: 0 }, { data: [] }])(
	"storage conformance refuses malformed stored prototype-key data $data",
	async ({ data }) => {
		class MalformedStorage extends MemoryStorage {
			override entry(id: EntryId, call: Context): Promise<StoredEntry>;
			override entry(conversation: ConversationId, id: EntryId, call: Context): Promise<StoredEntry>;
			override async entry(...args: [EntryId, Context] | [ConversationId, EntryId, Context]): Promise<StoredEntry> {
				const stored = args.length === 2 ? await super.entry(...args) : await super.entry(...args);
				return stored && { ...stored, entry: { ...stored.entry, data } };
			}
		}
		const storage = new MalformedStorage();
		try {
			const check = createStorageConformance({
				assertions: createExpectAssertions(expect),
				withStorage: (use) => use(storage),
			}).find((check) => check.name === "detaches prototype-like JSON keys without changing object prototypes");
			if (!check) throw new Error("The storage conformance case is missing");
			await expect(check.run()).rejects.toThrow("Expected an object in the stored fixture");
		} finally {
			await storage.close(context);
		}
	},
);
