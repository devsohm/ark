import { expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "../src/context/index.ts";
import { importStore } from "@ark/core/store/import";
import { openStore } from "@ark/core/store";
import { sqliteBackend } from "@ark/core/store/backend";
import { type ArchivePart } from "@ark/core/store/archive";
import { openNodeSqliteDatabase } from "../src/sqlite/node.ts";

for (const afterManifest of [false, true])
	test.each([
		{ label: "null", value: null },
		{ label: "unknown kind", value: { kind: "unknown-part" } },
	])(
		`invalid $label archive input after manifest=${afterManifest} closes its iterator and rolls back`,
		async ({ value }) => {
			const directory = await mkdtemp(join(tmpdir(), "ark-invalid-archive-")),
				file = join(directory, "store.sqlite");
			let closed = false,
				overread = false;
			try {
				const empty = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context),
					valid: ArchivePart[] = [];
				try {
					for await (const part of empty.export(context)) valid.push(part);
				} finally {
					await empty.close(context);
				}
				expect(valid[0]?.kind).toBe("manifest");
				async function* input() {
					try {
						if (afterManifest) yield valid[0];
						yield value;
						overread = true;
						yield { kind: "end", writes: 0 };
					} finally {
						closed = true;
					}
				}
				await expect(
					importStore(sqliteBackend(await openNodeSqliteDatabase(file)), input(), context),
				).rejects.toMatchObject({ code: "invalid", reason: "args" });
				expect(closed).toBe(true);
				expect(overread).toBe(false);
				const restored = await importStore(sqliteBackend(await openNodeSqliteDatabase(file)), valid, context);
				try {
					expect(restored.lastSeq).toBe(0);
					const parts: ArchivePart[] = [];
					for await (const part of restored.export(context)) parts.push(part);
					expect(parts).toEqual(valid);
				} finally {
					await restored.close(context);
				}
			} finally {
				await rm(directory, { recursive: true, force: true });
			}
		},
	);
