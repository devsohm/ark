import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	createSession,
	defineDoc,
	defineDocFamily,
	defineTask,
	MemoryStorage,
	StorageRequestError,
} from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { openNodeSqliteDatabase } from "../src/storage/sqlite/node.ts";
import { applySqliteMigrationsForSchema, createSqliteMigrations } from "../src/storage/sqlite/migrations.ts";
import { createSqliteSchema } from "../src/storage/sqlite/schema.ts";

test.each(["bad\0kind", "bad\ud800kind", "bad\udfffkind"])(
	"definitions refuse nonportable indexed identities: %j",
	(kind) => {
		const document = { kind, version: 1, scope: "session" as const, initial: () => ({}), checkpointWhen: () => false };
		expect(() => defineDoc(document)).toThrow(TypeError);
		expect(() => defineDocFamily({ ...document, family: true })).toThrow(TypeError);
		expect(() =>
			defineTask({
				name: kind,
				version: 1,
				initial: () => ({ phase: "done" as const }),
				phases: { done: async () => undefined },
				abort: async () => {},
			}),
		).toThrow(TypeError);
	},
);

test("family keys normalize cut surrogate pairs, accept leading quotes and reject absent-value collisions", async () => {
	const Notes = defineDocFamily({
		kind: '"notes',
		family: true,
		version: 1,
		scope: "session",
		initial: () => ({ n: 0 }),
		checkpointWhen: () => false,
	});
	const session = createSession(new MemoryStorage());
	try {
		await session.commit(async (tx) => {
			(await tx.doc(Notes, "cut\ud800", null)).n = 4;
		}, context);
		expect(await session.snapshot(Notes, "cut\ufffd", context)).toEqual({ n: 4 });
		for (const key of ["", "bad\0key"])
			await expect(session.commit((tx) => tx.doc(Notes, key, null), context)).rejects.toThrow(TypeError);
		expect(await session.snapshot(Notes, "cut\ud800", context)).toEqual({ n: 4 });
	} finally {
		await session.close(context);
	}
});

test("invalid requests fail at admission and direct reads without failing the session or calling storage", async () => {
	const backend = new MemoryStorage();
	const session = new SessionImpl(backend);
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const scan = vi.spyOn(backend, "scanTasks");
		const lookup = vi.spyOn(backend, "submissionByRequest");
		for (const requestId of ["", "bad\0request", "bad\ud800request"]) {
			await expect(
				session.commit(
					(tx) => tx.createSubmission({ type: "input", status: "queued", conversationId: conversation.id, requestId }),
					context,
				),
			).rejects.toThrow(TypeError);
			await expect(
				session.readOnLine((storage) => storage.submissionByRequest(conversation.id, requestId, context)),
			).rejects.toBeInstanceOf(StorageRequestError);
		}
		await expect(
			session.readOnLine((storage) => storage.scanTasks({ kind: "bad\ud800" }, 10, undefined, context)),
		).rejects.toBeInstanceOf(StorageRequestError);
		expect(scan).not.toHaveBeenCalled();
		expect(lookup).not.toHaveBeenCalled();
		const find = vi.spyOn(backend, "findDocument");
		await session.readOnLine((storage) =>
			storage.findDocument({ kind: "notes", key: "cut\ud800", scope: { kind: "session" } }, "current", context),
		);
		expect(find).toHaveBeenCalledWith(
			{ kind: "notes", key: "cut\ufffd", scope: { kind: "session" } },
			"current",
			context,
		);
		const valid = await session.commit(
			(tx) =>
				tx.createSubmission({
					type: "input",
					status: "queued",
					conversationId: conversation.id,
					requestId: '"request',
				}),
			context,
		);
		expect(
			await session.readOnLine((storage) => storage.submissionByRequest(conversation.id, '"request', context)),
		).toEqual(valid);
	} finally {
		await session.close(context);
	}
});

test.each([undefined, "tenant_"])(
	"SQLite upgrades old indexed string columns to plain text with prefix %j",
	async (prefix) => {
		const db = await openNodeSqliteDatabase(":memory:");
		const schema = createSqliteSchema(prefix),
			migrations = createSqliteMigrations(schema);
		try {
			await applySqliteMigrationsForSchema(
				db,
				schema,
				migrations.filter((m) => m.version <= 2),
			);
			await db.run(
				`INSERT INTO ${schema.tables.tasks} VALUES (2,1,?,'pending',0,0,'{}')`,
				JSON.stringify('"task\n\\ud800'),
			);
			await db.run(`INSERT INTO ${schema.tables.submissions} VALUES (3,1,?,'queued','{}')`, JSON.stringify("request"));
			await db.run(
				`INSERT INTO ${schema.tables.documents} VALUES (4,?,1,?,'session',0,1,NULL,'{}')`,
				JSON.stringify("notes"),
				JSON.stringify('"key'),
			);
			await applySqliteMigrationsForSchema(db, schema);
			expect(await db.get(`SELECT kind FROM ${schema.tables.tasks}`)).toEqual({ kind: '"task\n\\ud800' });
			expect(await db.get(`SELECT request_id FROM ${schema.tables.submissions}`)).toEqual({ request_id: "request" });
			expect(await db.get(`SELECT kind,key_value FROM ${schema.tables.documents}`)).toEqual({
				kind: "notes",
				key_value: '"key',
			});
			await applySqliteMigrationsForSchema(db, schema);
		} finally {
			await db.close();
		}
	},
);

test.each(["bad\ud800", "bad\0", "bad\udfff"])("SQLite refuses a lossy upgrade atomically: %j", async (value) => {
	const db = await openNodeSqliteDatabase(":memory:");
	const schema = createSqliteSchema("tenant_"),
		migrations = createSqliteMigrations(schema);
	try {
		await applySqliteMigrationsForSchema(
			db,
			schema,
			migrations.filter((m) => m.version <= 2),
		);
		await db.run(`INSERT INTO ${schema.tables.tasks} VALUES (2,1,?,'pending',0,0,'{}')`, JSON.stringify(value));
		await expect(applySqliteMigrationsForSchema(db, schema)).rejects.toThrow(/lone surrogate or NUL/);
		expect(await db.get(`SELECT kind FROM ${schema.tables.tasks}`)).toEqual({ kind: JSON.stringify(value) });
	} finally {
		await db.close();
	}
});
