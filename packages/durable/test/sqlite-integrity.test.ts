import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { expect, test, vi } from "vitest";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";
import type { DocumentCreate, DocumentId } from "../src/types.ts";

test("SQLite refuses changes to a retired document without advancing the session sequence", async () => {
	const storage = await openNodeSqliteStorage(":memory:");
	try {
		const id = await storage.mintId<DocumentId>();
		await commitWrites(
			storage,
			[
				{
					type: "document.create",
					record: { id, kind: "settings", scope: { kind: "session" } },
					content: { kind: "base", version: 1, value: { count: 1 } },
				},
			],
			context,
		);
		const retiredAt = await commitWrites(storage, [{ type: "document.retire", id }], context);
		const receive = vi.fn();
		const refused = await storage.commit(
			[[{ type: "document.change", id, content: { kind: "base", version: 1, value: { count: 2 } } }]],
			receive,
			context,
		);
		expect(refused).toMatchObject({ kind: "refused", stored: 0, refused: new Error(`Document ${id} is retired`) });
		expect(receive).not.toHaveBeenCalled();
		expect(await storage.document(id, "current", context)).toBeUndefined();
		expect(await commitWrites(storage, [], context)).toBe(retiredAt + 1);
	} finally {
		await storage.close(context);
	}
});

test.each(["missing base", "changed delta version"] as const)(
	"SQLite rejects a persisted document with $scenario and accepts a new checkpoint without losing its identity",
	async (damage) => {
		const directory = await mkdtemp(join(tmpdir(), "ark-sqlite-integrity-"));
		const file = join(directory, "session.sqlite");
		let storage = await openNodeSqliteStorage(file);
		try {
			const id = await storage.mintId<DocumentId>();
			const record: DocumentCreate = { id, kind: "settings", scope: { kind: "session" } };
			const createdAt = await commitWrites(
				storage,
				[{ type: "document.create", record, content: { kind: "base", version: 1, value: { count: 1 } } }],
				context,
			);
			const lastGood = await commitWrites(
				storage,
				[{ type: "document.change", id, content: { kind: "delta", version: 1, ops: [["s", ["count"], 2]] } }],
				context,
			);
			await storage.close(context);
			const database = await openNodeSqliteDatabase(file);
			try {
				if (damage === "missing base") await database.run("DELETE FROM document_revisions WHERE document_id = ?", id);
				else
					await database.run("UPDATE document_revisions SET version = 2 WHERE document_id = ? AND kind = 'delta'", id);
			} finally {
				await database.close();
			}
			storage = await openNodeSqliteStorage(file);
			await expect(storage.document(id, "current", context)).rejects.toThrow(
				damage === "missing base" ? "missing a required base" : "version boundary without a base",
			);
			if (damage === "missing base") {
				let adopted = false;
				expect(
					await storage.commit(
						[[{ type: "document.change", id, content: { kind: "delta", version: 1, ops: [] } }]],
						() => {
							adopted = true;
						},
						context,
					),
				).toMatchObject({ kind: "refused", stored: 0, refused: expect.any(Error) });
				expect(adopted).toBe(false);
			}
			expect(await storage.findDocument(record, "current", context)).toEqual({ ...record, createdAt });
			const repairedAt = await commitWrites(
				storage,
				[{ type: "document.change", id, content: { kind: "base", version: 2, value: { count: 3 } } }],
				context,
			);
			expect(repairedAt).toBe(lastGood + 1);
			expect(await storage.document(id, "current", context)).toEqual({
				record: { ...record, createdAt },
				version: 2,
				value: { count: 3 },
				deltasSinceBase: 0,
			});
			await storage.close(context);
			storage = await openNodeSqliteStorage(file);
			expect(await storage.document(id, "current", context)).toMatchObject({
				record: { ...record, createdAt },
				version: 2,
				value: { count: 3 },
			});
		} finally {
			await storage.close(context);
			await rm(directory, { recursive: true, force: true });
		}
	},
);
