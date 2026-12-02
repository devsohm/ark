import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { SessionFailed } from "../src/errors.ts";
import { GuardedStorage } from "../src/session/storage.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import { ROOT_CONVERSATION_ID } from "../src/types.ts";

test("closing guarded storage drains an admitted read and rejects new reads and commits", async () => {
	const backend = new MemoryStorage();
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	const read = backend.conversation.bind(backend);
	vi.spyOn(backend, "conversation").mockImplementation(async (...args) => {
		entered.resolve();
		await release.promise;
		return read(...args);
	});
	const close = vi.spyOn(backend, "close");
	const failures: unknown[] = [];
	const storage = new GuardedStorage(backend, { failure: undefined, fail: (error) => failures.push(error) });
	const pending = storage.conversation(ROOT_CONVERSATION_ID, context);
	await entered.promise;
	const closing = storage.close(context);
	try {
		await expect(storage.conversation(ROOT_CONVERSATION_ID, context)).rejects.toThrow("Session is closed");
		await expect(storage.commit([[]], () => {}, context)).rejects.toThrow("Session is closed");
		expect(close).not.toHaveBeenCalled();
		release.resolve();
		await expect(pending).resolves.toBeUndefined();
		await closing;
		expect(close).toHaveBeenCalledOnce();
		expect(failures).toEqual([]);
	} finally {
		release.resolve();
		await closing;
		vi.restoreAllMocks();
	}
});

test("a recorded session failure prevents further backend operations and preserves its cause", async () => {
	const backend = new MemoryStorage(),
		cause = new Error("Session failed during publication");
	const read = vi.spyOn(backend, "conversation"),
		commit = vi.spyOn(backend, "commit");
	const reported: unknown[] = [];
	const storage = new GuardedStorage(backend, { failure: { error: cause }, fail: (error) => reported.push(error) });
	try {
		for (const operation of [
			storage.conversation(ROOT_CONVERSATION_ID, context),
			storage.commit([[]], () => {}, context),
		]) {
			await expect(operation).rejects.toBeInstanceOf(SessionFailed);
			await expect(operation).rejects.toMatchObject({ cause });
		}
		expect(read).not.toHaveBeenCalled();
		expect(commit).not.toHaveBeenCalled();
		expect(reported).toEqual([]);
	} finally {
		await storage.close(context);
		vi.restoreAllMocks();
	}
});
