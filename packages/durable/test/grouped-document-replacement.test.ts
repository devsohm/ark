import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../core/src/context/index.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import type { DocumentId, Seq, StorageWrite } from "../src/types.ts";

test.each(["memory", "sqlite"] as const)(
	"a %s commit group retires an address before replacing and changing its current document",
	async (backend) => {
		const storage = backend === "memory" ? new MemoryStorage() : await openNodeSqliteStorage(":memory:");
		try {
			const first = await storage.mintId<DocumentId>();
			const next = await storage.mintId<DocumentId>();
			const create = (id: DocumentId, count: number): StorageWrite => ({
				type: "document.create",
				record: { id, kind: "stream", key: "one", scope: { kind: "session" } },
				content: { kind: "base", version: 1, value: { count } },
			});
			expect(await storage.commit([[create(first, 0)]], () => {}, context)).toEqual({ kind: "stored", stored: 1 });
			const receipts: { index: number; seq: Seq }[] = [];
			expect(
				await storage.commit(
					[
						[{ type: "document.retire", id: first }],
						[create(next, 1)],
						[{ type: "document.change", id: next, content: { kind: "base", version: 1, value: { count: 2 } } }],
					],
					(index, seq) => receipts.push({ index, seq }),
					context,
				),
			).toEqual({ kind: "stored", stored: 3 });
			expect(receipts.map((receipt) => receipt.index)).toEqual([0, 1, 2]);
			expect(receipts[1]!.seq).toBe(receipts[0]!.seq + 1);
			expect(receipts[2]!.seq).toBe(receipts[1]!.seq + 1);
			expect(await storage.document(first, "current", context)).toBeUndefined();
			expect(await storage.document(next, "current", context)).toMatchObject({
				record: { id: next, key: "one" },
				value: { count: 2 },
			});
			expect(
				(await storage.findDocument({ kind: "stream", key: "one", scope: { kind: "session" } }, "current", context))
					?.id,
			).toBe(next);
			expect(
				(await storage.scanDocuments({ scope: { kind: "session" }, at: "current" }, 10, undefined, context)).items.map(
					(row) => row.id,
				),
			).toEqual([next]);
		} finally {
			await storage.close(context);
		}
	},
);
