import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	defineDoc,
	defineEntry,
	MemoryStorage,
	type CommitPublication,
	type EntryId,
	type ReportInfo,
} from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

const Receipt = defineEntry<{ count: number }>("scope.receipt");

class ScopedStorage extends MemoryStorage {
	scope: (publish: () => void) => void = (publish) => publish();
	publishing(publish: () => void): void {
		this.scope(publish);
	}
}

class ReportingSession extends SessionImpl {
	readonly reports: { error: unknown; info: ReportInfo }[] = [];
	override report(error: unknown, info: ReportInfo = { kind: "listener_error" }): void {
		this.reports.push({ error, info });
	}
}

test("a deferred document keeps its prepared revision until delayed publication releases the next editor", async () => {
	const Progress = defineDoc({
		kind: "scope.deferred-progress",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const Untouched = defineDoc({
		kind: "scope.untouched-progress",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const storage = new ScopedStorage(),
		session = new ReportingSession(storage),
		entered = Promise.withResolvers<() => void>(),
		values: number[] = [];
	let release: (() => void) | undefined;
	try {
		const conversation = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await tx.doc(Progress, conversation.id);
			await tx.doc(Untouched, conversation.id);
			return conversation;
		}, context);
		await session.observeDoc(
			Progress,
			conversation.id,
			{
				advance(frame) {
					if (frame.kind === "value") values.push(frame.value.count);
				},
				end() {},
			},
			context,
		);
		storage.scope = (publish) => entered.resolve(publish);
		const options = { persistence: { kind: "deferred", withinMs: Infinity } } as const;
		const first = session.commit(
			async (tx) => {
				(await tx.doc(Progress, conversation.id)).count++;
				await tx.doc(Untouched, conversation.id);
			},
			context,
			options,
		);
		release = await entered.promise;
		let editedAgain = false;
		const second = session.commit(
			async (tx) => {
				(await tx.doc(Progress, conversation.id)).count++;
				editedAgain = true;
			},
			context,
			options,
		);
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(editedAgain).toBe(false);
		expect(values).toEqual([]);
		storage.scope = (publish) => publish();
		release();
		await Promise.all([first, second]);
		expect(values).toEqual([1, 2]);
		expect(await session.snapshot(Untouched, conversation.id, context)).toEqual({ count: 0 });
		await session.commit(async (tx) => {
			(await tx.doc(Progress, conversation.id)).count++;
		}, context);
		const record = await storage.findDocument(
			{ kind: Progress.definition.kind, scope: { kind: "conversation", conversationId: conversation.id } },
			"current",
			context,
		);
		if (record === undefined) throw new Error("The deferred document was not persisted");
		expect((await storage.document(record.id, "current", context))?.value).toEqual({ count: 3 });
		expect(values).toEqual([1, 2, 3]);
		expect(session.reports).toEqual([]);
	} finally {
		storage.scope = (publish) => publish();
		release?.();
		await session.close(context);
	}
});

test("a stored commit survives an acknowledgement failure while a separate listener error is reported", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-publication-errors-")),
		path = join(directory, "session.sqlite");
	const storage = await openNodeSqliteStorage(path),
		session = new ReportingSession(storage);
	const acknowledgementFailure = new Error("Storage acknowledgement lost"),
		listenerFailure = new Error("Publication listener failed");
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const published: CommitPublication[] = [];
		session.observeCommits({ advance: (publication) => published.push(publication), end() {} });
		session.followCommits(() => {
			throw listenerFailure;
		});
		const commit = storage.commit.bind(storage);
		storage.commit = async (...args) => {
			await commit(...args);
			throw acknowledgementFailure;
		};
		await expect(
			session.commit((tx) => tx.appendEntry(conversation.id, { kind: Receipt.kind, data: { count: 1 } }), context),
		).rejects.toBe(acknowledgementFailure);
		expect(await session.closed).toEqual({ kind: "failed", error: acknowledgementFailure });
		expect(published).toMatchObject([
			{ changes: [{ type: "entry", value: { kind: Receipt.kind, data: { count: 1 } } }] },
		]);
		expect(session.reports).toEqual([
			{ error: listenerFailure, info: { kind: "listener_error" } },
			{ error: acknowledgementFailure, info: { kind: "storage_failed" } },
		]);
		const reopened = await openNodeSqliteStorage(path);
		try {
			expect(
				(await reopened.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items,
			).toMatchObject([{ kind: Receipt.kind, data: { count: 1 } }]);
		} finally {
			await reopened.close(context);
		}
	} finally {
		await session.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test("storage publication defers settlement, dependent reads and observers until its callback runs", async () => {
	const storage = new ScopedStorage(),
		session = new ReportingSession(storage);
	const entered = Promise.withResolvers<() => void>(),
		admitted = Promise.withResolvers<EntryId>();
	const published: CommitPublication[] = [];
	let release: (() => void) | undefined;
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		session.observeCommits({ advance: (frame) => published.push(frame), end() {} });
		storage.scope = (publish) => entered.resolve(publish);
		let settled = false,
			readSettled = false;
		const writing = session
			.commit(async (tx) => {
				const entry = await tx.appendEntry(conversation.id, { kind: Receipt.kind, data: { count: 1 } });
				admitted.resolve(entry.id);
				return entry;
			}, context)
			.then((entry) => {
				settled = true;
				return entry;
			});
		const id = await admitted.promise;
		release = await entered.promise;
		const reading = session
			.commit((tx) => tx.entry(Receipt, id), context)
			.then((entry) => {
				readSettled = true;
				return entry;
			});
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect((await storage.entry(id, context))?.entry.data).toEqual({ count: 1 });
		expect({ settled, readSettled, published }).toEqual({ settled: false, readSettled: false, published: [] });
		storage.scope = (publish) => publish();
		release();
		const [written, read] = await Promise.all([writing, reading]);
		expect(read).toEqual(written);
		expect(published).toMatchObject([{ changes: [{ type: "entry", value: { id, data: { count: 1 } } }] }]);
		release();
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(published).toHaveLength(1);
		expect(session.reports).toEqual([]);
	} finally {
		storage.scope = (publish) => publish();
		release?.();
		await session.close(context);
	}
});

test.each(["throw-before", "throw-after", "duplicate"] as const)(
	"a %s publication scope adopts its durable entry once and leaves the session usable",
	async (mode) => {
		const failure = new Error("Publication scope failed"),
			storage = new ScopedStorage();
		const session = new ReportingSession(storage),
			published: CommitPublication[] = [];
		try {
			const conversation = await session.commit(
				(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
				context,
			);
			session.observeCommits({ advance: (frame) => published.push(frame), end() {} });
			storage.scope = (publish) => {
				if (mode === "throw-before") throw failure;
				publish();
				if (mode === "throw-after") throw failure;
				publish();
			};
			const entry = await session.commit(
				(tx) => tx.appendEntry(conversation.id, { kind: Receipt.kind, data: { count: 1 } }),
				context,
			);
			expect(published).toMatchObject([{ changes: [{ type: "entry", value: { id: entry.id } }] }]);
			expect(session.reports).toEqual(
				mode === "duplicate" ? [] : [{ error: failure, info: { kind: "listener_error" } }],
			);
			storage.scope = (publish) => publish();
			await session.commit(
				(tx) => tx.appendEntry(conversation.id, { kind: Receipt.kind, data: { count: 2 } }),
				context,
			);
			expect(
				(
					await storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, 10, undefined, context)
				).items.map((entry) => entry.data),
			).toEqual([{ count: 1 }, { count: 2 }]);
			expect(published).toHaveLength(2);
		} finally {
			storage.scope = (publish) => publish();
			await session.close(context);
		}
	},
);

test("a late publication cannot expose stored data through an already failed session", async () => {
	const storage = new ScopedStorage(),
		session = new ReportingSession(storage);
	const entered = Promise.withResolvers<() => void>();
	const published: CommitPublication[] = [];
	let release: (() => void) | undefined;
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		session.observeCommits({ advance: (frame) => published.push(frame), end() {} });
		storage.scope = (publish) => entered.resolve(publish);
		const writing = session.commit(
			(tx) => tx.appendEntry(conversation.id, { kind: Receipt.kind, data: { count: 1 } }),
			context,
		);
		const failure = new Error("Session failed during publication");
		const rejected = expect(writing).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
		release = await entered.promise;
		expect(
			(await storage.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).items.map(
				(entry) => entry.data,
			),
		).toEqual([{ count: 1 }]);
		session.fail(failure);
		release();
		await rejected;
		expect(published).toEqual([]);
		await session.close(context);
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		await expect(storage.scanEntries({ conversationId: conversation.id }, 10, undefined, context)).rejects.toThrow(
			/closed/,
		);
	} finally {
		storage.scope = (publish) => publish();
		release?.();
		await session.close(context);
	}
});

test("deferred persistence does not postpone a record write", async () => {
	const storage = new ScopedStorage(),
		session = new ReportingSession(storage);
	const published: CommitPublication[] = [];
	try {
		const conversation = await session.commit(
			(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		session.observeCommits({ advance: (frame) => published.push(frame), end() {} });
		const entry = await session.commit(
			(tx) => tx.appendEntry(conversation.id, { kind: Receipt.kind, data: { count: 1 } }),
			context,
			{ persistence: { kind: "deferred", withinMs: Infinity } },
		);
		expect((await storage.entry(entry.id, context))?.entry).toEqual(entry);
		expect(published).toMatchObject([{ changes: [{ type: "entry", value: { id: entry.id } }] }]);
	} finally {
		await session.close(context);
	}
});

test("batched publications yield between commits when setImmediate is unavailable", async () => {
	const storage = new ScopedStorage(),
		session = new ReportingSession(storage);
	const entered = Promise.withResolvers<() => void>(),
		prepared = Promise.withResolvers<void>();
	const published: EntryId[] = [];
	let release: (() => void) | undefined;
	try {
		const conversations = await session.commit(async (tx) => {
			const ids = [];
			for (let index = 0; index < 3; index++)
				ids.push((await tx.createConversation({ ownership: { kind: "ownerless" } })).id);
			return ids;
		}, context);
		session.observeCommits({
			advance(frame) {
				for (const change of frame.changes) if (change.type === "entry") published.push(change.value.id);
			},
			end() {},
		});
		storage.scope = (publish) => entered.resolve(publish);
		const first = session.commit((tx) => tx.appendEntry(conversations[0], { kind: Receipt.kind }), context);
		release = await entered.promise;
		let preparedCount = 0;
		const later = conversations.slice(1).map((id) =>
			session.commit(async (tx) => {
				const entry = await tx.appendEntry(id, { kind: Receipt.kind });
				if (++preparedCount === 2) prepared.resolve();
				return entry;
			}, context),
		);
		await prepared.promise;
		await new Promise<void>((resolve) => setImmediate(resolve));
		let seenAtSecond: number | undefined;
		const second = later[0].then((entry) => {
			seenAtSecond = published.length;
			return entry;
		});
		storage.scope = (publish) => publish();
		vi.stubGlobal("setImmediate", undefined);
		release();
		const entries = await Promise.all([first, second, later[1]]);
		expect(published).toEqual(entries.map((entry) => entry.id));
		expect(seenAtSecond).toBe(2);
		expect(session.reports).toEqual([]);
	} finally {
		vi.unstubAllGlobals();
		storage.scope = (publish) => publish();
		release?.();
		await session.close(context);
	}
});
