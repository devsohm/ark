import type { SqliteDatabase } from "@ark/core/sqlite";

export class Backend {
	readonly db: SqliteDatabase;
	constructor(db: SqliteDatabase) {
		this.db = db;
	}
}
export function sqliteBackend(db: SqliteDatabase): Backend {
	return new Backend(db);
}
