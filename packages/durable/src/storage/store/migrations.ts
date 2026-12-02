import type { Context } from "@ark/core/context";
import type { ObjectsStore } from "@ark/core/store";
import { identityProblem } from "../../identifiers.ts";
import type { DocumentRecord } from "../../types.ts";
import { addressOf } from "./documents.ts";

export async function migrateDocumentAddresses(store: ObjectsStore, owner: string, context: Context): Promise<void> {
	const candidates = await store.read(
		(db) =>
			db.all<{ id: number; kind: string; key: string; meta: string }>(
				`SELECT id,kind,key,meta FROM objects_documents WHERE id IN (SELECT id FROM objects_documents WHERE owner = ? AND (namespace = 'session' OR namespace GLOB 'conversation:*' OR namespace GLOB 'task:*') AND kind GLOB '"*')`,
				owner,
			),
		context,
	);
	const updates: { id: number; kind: string; key: string }[] = [];
	for (const row of candidates) {
		const record = JSON.parse(row.meta) as DocumentRecord;
		const problem =
			identityProblem("Document kind", record.kind) ??
			(record.key === undefined ? undefined : identityProblem("Document key", record.key));
		if (problem !== undefined) throw new Error(`StoreStorage: document ${row.id} cannot be migrated: ${problem}`);
		const address = addressOf(record, owner),
			key = address.key ?? "";
		if (row.kind !== address.kind || row.key !== key) updates.push({ id: row.id, kind: address.kind, key });
	}
	if (updates.length === 0) return;
	// Address maintenance takes no commit sequence, so synced copies can still replay later commits.
	await store.maintain(async (db) => {
		for (const row of updates)
			await db.run("UPDATE objects_documents SET kind = ?, key = ? WHERE id = ?", row.kind, row.key, row.id);
	});
}
