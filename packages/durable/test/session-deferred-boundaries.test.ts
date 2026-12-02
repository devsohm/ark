import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import {
	createSession,
	defineDoc,
	MemoryStorage,
	type ConversationId,
	type Session,
	type Storage,
} from "../src/index.ts";
import { SessionImpl } from "../src/session/session.ts";
import { openNodeSqliteStorage } from "../src/storage/sqlite/node.ts";

const Counter = defineDoc({
	kind: "deferred-counter",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ count: 0 }),
	checkpointWhen: () => false,
});

async function createCounter(session: Session) {
	return session.commit(async (tx) => {
		const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
		await tx.doc(Counter, conversation.id);
		return conversation.id;
	}, context);
}

async function storedCounter(storage: Pick<Storage, "findDocument">, conversationId: ConversationId) {
	const record = await storage.findDocument(
		{ kind: Counter.definition.kind, scope: { kind: "conversation", conversationId } },
		"current",
		context,
	);
	if (!record) throw new Error("Counter document was not persisted");
	return record.id;
}

test("an earlier deferred deadline flushes the complete value while observers see each admitted update", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(1000);
	const storage = new MemoryStorage(),
		session = createSession(storage);
	const seen: number[] = [];
	try {
		const conversationId = await createCounter(session);
		const id = await storedCounter(storage, conversationId);
		await session.observeDoc(
			Counter,
			conversationId,
			{
				advance: (frame) => {
					if (frame.kind === "value") seen.push(frame.value.count);
				},
				end() {},
			},
			context,
		);
		await session.commit(
			async (tx) => {
				(await tx.doc(Counter, conversationId)).count = 1;
			},
			context,
			{ persistence: { kind: "deferred", withinMs: 100 } },
		);
		await vi.advanceTimersByTimeAsync(10);
		await session.commit(
			async (tx) => {
				(await tx.doc(Counter, conversationId)).count = 2;
			},
			context,
			{ persistence: { kind: "deferred", withinMs: 20 } },
		);
		expect((await storage.document(id, "current", context))?.value).toEqual({ count: 0 });
		expect(await session.snapshot(Counter, conversationId, context)).toEqual({ count: 2 });
		expect(seen).toEqual([1, 2]);
		await vi.advanceTimersByTimeAsync(19);
		expect((await storage.document(id, "current", context))?.value).toEqual({ count: 0 });
		await vi.advanceTimersByTimeAsync(1);
		await session.commit(() => {}, context);
		expect((await storage.document(id, "current", context))?.value).toEqual({ count: 2 });
		expect(seen).toEqual([1, 2]);
	} finally {
		await session.close(context);
		vi.useRealTimers();
	}
});

test("an immediate document update absorbs pending deferred changes without losing increments", async () => {
	const storage = new MemoryStorage(),
		session = createSession(storage);
	try {
		const conversationId = await createCounter(session);
		const id = await storedCounter(storage, conversationId);
		for (let index = 0; index < 3; index++)
			await session.commit(
				async (tx) => {
					(await tx.doc(Counter, conversationId)).count++;
				},
				context,
				{ persistence: { kind: "deferred", withinMs: Infinity } },
			);
		expect((await storage.document(id, "current", context))?.value).toEqual({ count: 0 });
		await session.commit(async (tx) => {
			(await tx.doc(Counter, conversationId)).count++;
		}, context);
		expect((await storage.document(id, "current", context))?.value).toEqual({ count: 4 });
		expect(await session.snapshot(Counter, conversationId, context)).toEqual({ count: 4 });
	} finally {
		await session.close(context);
	}
});

test("loading a newer definition flushes its older deferred value before applying the read migration", async () => {
	const storage = new MemoryStorage(),
		session = createSession(storage);
	const NewCounter = defineDoc({
		...Counter.definition,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		version: 2,
		migrate(value) {
			if (typeof value.count !== "number") throw new Error("Missing counter value");
			return { count: value.count * 10 };
		},
	});
	try {
		const conversationId = await createCounter(session);
		const id = await storedCounter(storage, conversationId);
		await session.commit(
			async (tx) => {
				(await tx.doc(Counter, conversationId)).count = 3;
			},
			context,
			{ persistence: { kind: "deferred", withinMs: Infinity } },
		);
		expect(await session.snapshot(NewCounter, conversationId, context)).toEqual({ count: 30 });
		expect(await storage.document(id, "current", context)).toMatchObject({ version: 1, value: { count: 3 } });
		await session.commit(async (tx) => {
			(await tx.doc(NewCounter, conversationId)).count++;
		}, context);
		expect(await storage.document(id, "current", context)).toMatchObject({ version: 2, value: { count: 31 } });
	} finally {
		await session.close(context);
	}
});

test("persisting a read migration without an edit does not deliver a duplicate document value", async () => {
	const storage = new MemoryStorage(),
		session = createSession(storage),
		seen: number[] = [];
	const NewCounter = defineDoc({
		...Counter.definition,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		version: 2,
		migrate(value) {
			if (typeof value.count !== "number") throw new Error("Missing counter value");
			return { count: value.count * 10 };
		},
	});
	try {
		const conversationId = await createCounter(session);
		await session.commit(async (tx) => {
			(await tx.doc(Counter, conversationId)).count = 3;
		}, context);
		const id = await storedCounter(storage, conversationId);
		const observation = await session.observeDoc(
			NewCounter,
			conversationId,
			{
				advance(frame) {
					if (frame.kind === "value") seen.push(frame.value.count);
				},
				end() {},
			},
			context,
		);
		expect(observation?.value).toEqual({ count: 30 });
		expect(await storage.document(id, "current", context)).toMatchObject({ version: 1, value: { count: 3 } });
		await session.commit(async (tx) => {
			expect((await tx.doc(NewCounter, conversationId)).count).toBe(30);
		}, context);
		expect(await storage.document(id, "current", context)).toMatchObject({ version: 2, value: { count: 30 } });
		expect(seen).toEqual([]);
		await session.commit(async (tx) => {
			(await tx.doc(NewCounter, conversationId)).count++;
		}, context);
		expect(seen).toEqual([31]);
		expect(observation?.value).toEqual({ count: 30 });
		expect(await session.snapshot(NewCounter, conversationId, context)).toEqual({ count: 31 });
	} finally {
		await session.close(context);
	}
});

test("unloading documents flushes deferred state and a later snapshot reconstructs it from storage", async () => {
	const storage = new MemoryStorage(),
		session = new SessionImpl(storage);
	try {
		const conversationId = await createCounter(session);
		const id = await storedCounter(storage, conversationId);
		await session.commit(
			async (tx) => {
				(await tx.doc(Counter, conversationId)).count = 9;
			},
			context,
			{ persistence: { kind: "deferred", withinMs: Infinity } },
		);
		await session.unloadDocuments();
		expect((await storage.document(id, "current", context))?.value).toEqual({ count: 9 });
		expect(await session.snapshot(Counter, conversationId, context)).toEqual({ count: 9 });
	} finally {
		await session.close(context);
	}
});

test("a failed deferred flush still closes storage and publishes the original failure", async () => {
	const failure = new Error("Deferred storage write failed");
	class Storage extends MemoryStorage {
		refuse = false;
		override async commit(...args: Parameters<MemoryStorage["commit"]>) {
			if (this.refuse) throw failure;
			return super.commit(...args);
		}
	}
	const storage = new Storage(),
		session = createSession(storage);
	const closed = vi.spyOn(storage, "close");
	const conversationId = await createCounter(session);
	await session.commit(
		async (tx) => {
			(await tx.doc(Counter, conversationId)).count = 1;
		},
		context,
		{ persistence: { kind: "deferred", withinMs: Infinity } },
	);
	storage.refuse = true;
	await expect(session.close(context)).rejects.toThrow();
	expect(await session.closed).toEqual({ kind: "failed", error: failure });
	expect(closed).toHaveBeenCalledOnce();
});

test("a failed timer-driven deferred flush seals the session and reopening retains its last stored value", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-deferred-flush-")),
		path = join(directory, "session.sqlite");
	const storage = await openNodeSqliteStorage(path),
		session = createSession(storage),
		failure = new Error("Deferred flush unavailable");
	vi.useFakeTimers();
	try {
		const conversationId = await createCounter(session),
			id = await storedCounter(storage, conversationId);
		const watch = await session.watchDoc(Counter, conversationId, context);
		if (!watch) throw new Error("Expected the stored counter");
		watch.start(async () => {});
		try {
			await session.commit(
				async (tx) => {
					(await tx.doc(Counter, conversationId)).count = 7;
				},
				context,
				{ persistence: { kind: "deferred", withinMs: 20 } },
			);
			expect(watch.value.count).toBe(7);
			expect((await storage.document(id, "current", context))?.value).toEqual({ count: 0 });
			storage.commit = async () => {
				throw failure;
			};
			await vi.advanceTimersByTimeAsync(20);
			expect(await session.closed).toEqual({ kind: "failed", error: failure });
			expect(await watch.closed).toMatchObject({ kind: "failed" });
			await expect(session.snapshot(Counter, conversationId, context)).rejects.toMatchObject({
				name: "SessionFailed",
				cause: failure,
			});
			const reopened = await openNodeSqliteStorage(path),
				recovered = createSession(reopened);
			try {
				expect(await recovered.snapshot(Counter, conversationId, context)).toEqual({ count: 0 });
			} finally {
				await recovered.close(context);
			}
		} finally {
			await watch.stop();
		}
	} finally {
		await session.close(context);
		vi.useRealTimers();
		await rm(directory, { recursive: true, force: true });
	}
});

test("a vanished stored document fails a reload instead of manufacturing an initial value", async () => {
	class Storage extends MemoryStorage {
		missing = false;
		override async document(...args: Parameters<MemoryStorage["document"]>) {
			return this.missing ? undefined : super.document(...args);
		}
	}
	const storage = new Storage(),
		session = new SessionImpl(storage);
	try {
		const conversationId = await createCounter(session);
		await session.unloadDocuments();
		storage.missing = true;
		await expect(session.snapshot(Counter, conversationId, context)).rejects.toThrow(/cannot be read/);
	} finally {
		await session.close(context);
	}
});

test.each([false, true])(
	"retirement removes held state and permits a fresh document, with acquisition %s",
	async (acquire) => {
		const storage = new MemoryStorage(),
			session = createSession(storage);
		try {
			const conversationId = await createCounter(session),
				id = await storedCounter(storage, conversationId);
			await session.commit(
				async (tx) => {
					(await tx.doc(Counter, conversationId)).count = 17;
				},
				context,
				{ persistence: { kind: "deferred", withinMs: Infinity } },
			);
			expect((await storage.document(id, "current", context))?.value).toEqual({ count: 0 });
			await session.commit(async (tx) => {
				if (acquire) expect((await tx.doc(Counter, conversationId)).count).toBe(17);
				await tx.retireDoc(Counter, conversationId);
			}, context);
			expect(await session.snapshot(Counter, conversationId, context)).toBeUndefined();
			expect(await storage.document(id, "current", context)).toBeUndefined();
			await session.commit(async (tx) => {
				expect((await tx.doc(Counter, conversationId)).count).toBe(0);
			}, context);
			const freshId = await storedCounter(storage, conversationId);
			expect(freshId).not.toBe(id);
			expect((await storage.document(freshId, "current", context))?.value).toEqual({ count: 0 });
		} finally {
			await session.close(context);
		}
	},
);

test("retirement waits for an earlier admitted write to the same document", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let blocking = false;
	class Storage extends MemoryStorage {
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			if (blocking) {
				blocking = false;
				entered.resolve();
				await release.promise;
			}
			return super.commit(...args);
		}
	}
	const storage = new Storage(),
		session = createSession(storage);
	try {
		const conversationId = await createCounter(session),
			id = await storedCounter(storage, conversationId);
		blocking = true;
		const changing = session.commit(async (tx) => {
			(await tx.doc(Counter, conversationId)).count = 23;
		}, context);
		await entered.promise;
		let retired = false;
		const retiring = session.commit(async (tx) => {
			await tx.retireDoc(Counter, conversationId);
			retired = true;
		}, context);
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
		expect(retired).toBe(false);
		release.resolve();
		await Promise.all([changing, retiring]);
		expect(retired).toBe(true);
		expect(await storage.document(id, "current", context)).toBeUndefined();
		expect(await session.snapshot(Counter, conversationId, context)).toBeUndefined();
	} finally {
		release.resolve();
		await session.close(context);
	}
});
