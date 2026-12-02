import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { applySqliteMigrations, SQLITE_MIGRATIONS, SqliteStorage } from "../src/storage/sqlite/index.ts";
import { createSqliteMigrations } from "../src/storage/sqlite/migrations.ts";
import { createSqliteSchema } from "../src/storage/sqlite/schema.ts";
import { openNodeSqliteDatabase } from "../src/storage/sqlite/node.ts";
import { ROOT_CONVERSATION_ID } from "../src/index.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

describe("SQLite migration statements", () => {
	it("emits the metadata initialization immediately after its table", () => {
		expect(SQLITE_MIGRATIONS[0]?.statements.slice(0, 2)).toEqual([
			"CREATE TABLE durable_metadata (\n\t\t\tsingleton INTEGER PRIMARY KEY CHECK (singleton = 1),\n\t\t\tnext_id TEXT NOT NULL,\n\t\t\tnext_seq INTEGER NOT NULL\n\t\t) STRICT",
			"INSERT INTO durable_metadata (singleton, next_id, next_seq) VALUES (1, '2', 1)",
		]);
	});
	it("places each table's indexes before creating the next table", () => {
		const statements = createSqliteMigrations(createSqliteSchema("app_"))[0]?.statements;
		expect(statements?.slice(4, 6)).toEqual([
			"CREATE INDEX app_conversations_by_owner_conversation ON app_conversations (owner_conversation_id, id)",
			"CREATE INDEX app_conversations_by_owner_task ON app_conversations (owner_task_id, id)",
		]);
	});
	it("the public migration entry point can reopen an initialized session without changing its records", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		try {
			await applySqliteMigrations(database);
			const storage = await SqliteStorage.open(database);
			await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
			await applySqliteMigrations(database);
			expect(await storage.conversation(ROOT_CONVERSATION_ID, context)).toEqual({ id: ROOT_CONVERSATION_ID });
			expect(await database.get("SELECT next_id, next_seq FROM durable_metadata")).toEqual({
				next_id: "2",
				next_seq: 2,
			});
		} finally {
			await database.close();
		}
	});
	it("a failed custom migration rolls back its schema and can be retried", async () => {
		const database = await openNodeSqliteDatabase(":memory:");
		const migrations = [
			{ version: 1, statements: ["CREATE TABLE extension_data (value TEXT)"] },
			{ version: 2, statements: ["INSERT INTO extension_data VALUES ('retained')", "SELECT * FROM absent_table"] },
		];
		try {
			await expect(applySqliteMigrations(database, migrations)).rejects.toThrow();
			expect(
				await database.all("SELECT name FROM sqlite_master WHERE name IN ('durable_schema', 'extension_data')"),
			).toEqual([]);
			await applySqliteMigrations(database, [
				migrations[0]!,
				{ version: 2, statements: ["INSERT INTO extension_data VALUES ('retained')"] },
			]);
			expect(await database.all("SELECT value FROM extension_data")).toEqual([{ value: "retained" }]);
			await expect(applySqliteMigrations(database, [migrations[0]!])).rejects.toThrow("newer than supported");
			expect(await database.all("SELECT value FROM extension_data")).toEqual([{ value: "retained" }]);
		} finally {
			await database.close();
		}
	});
});
