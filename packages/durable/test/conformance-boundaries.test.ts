import type { JsonValue } from "@ark/core/json";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { seqFromNumber } from "../src/identifiers.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import { createEnvConformance, createExpectAssertions, createStorageConformance } from "../src/conformance/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import type { FileChange } from "../src/environments/index.ts";
import type { DocumentId, JsonObject, Seq, StoredDocument } from "../src/types.ts";

it("the storage conformance helper rejects a driver with a missing ID allocator", async () => {
	const storage = new MemoryStorage();
	Object.defineProperty(storage, "mintId", { value: undefined, configurable: true });
	try {
		const [check] = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		});
		if (!check) throw new Error("Missing ID allocation check");
		await expect(check.run()).rejects.toBeInstanceOf(TypeError);
	} finally {
		await storage.close(context);
	}
});

it("the storage conformance helper detects a repeated continuation page", async () => {
	const storage = new MemoryStorage(),
		scan = storage.scanTasks.bind(storage);
	let repeated = false,
		resumptions = 0;
	const fault = vi.spyOn(storage, "scanTasks").mockImplementation(async (...args) => {
		const page = await scan(...args);
		if (args[2] !== undefined) {
			resumptions++;
			if (!repeated) {
				repeated = true;
				return { ...page, next: args[2] };
			}
		}
		return page;
	});
	try {
		const check = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		}).find((check) => check.name === "scans tables in either ID order and continues a cursor in its order");
		if (!check) throw new Error("Missing cursor conformance check");
		await expect(check.run()).rejects.toThrow();
		expect(repeated).toBe(true);
		expect(resumptions).toBe(2);
	} finally {
		fault.mockRestore();
		await storage.close(context);
	}
});

it.each([
	"receives durable records before resolution and never receives refused writes",
	"keeps the accepted prefix when a later batch claims a previously stored ID",
	"checks malformed document actions before any row in their batch is written",
	"copies the state left by earlier batches and refuses a copy that changes its own source",
])("the conformance case '%s' detects a lost refusal disposition even when its count is correct", async (name) => {
	const storage = new MemoryStorage(),
		commit = storage.commit.bind(storage);
	let altered = 0;
	const fault = vi.spyOn(storage, "commit").mockImplementation(async (...args) => {
		const result = await commit(...args);
		if (result.kind !== "refused") return result;
		altered++;
		return { kind: "stored", stored: result.stored };
	});
	try {
		const check = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		}).find((check) => check.name === name);
		if (!check) throw new Error("Missing refusal conformance check");
		await expect(check.run()).rejects.toThrow("Expected a refused commit");
		expect(altered).toBe(1);
	} finally {
		fault.mockRestore();
		await storage.close(context);
	}
});

it.each(["receipt for refused work", "accepted source mutation", "accepted kind mismatch"] as const)(
	"the conformance helper rejects an adapter that reports %s",
	async (defect) => {
		const storage = new MemoryStorage(),
			commit = storage.commit.bind(storage);
		let injected = 0;
		const fault = vi.spyOn(storage, "commit").mockImplementation(async (batches, receive, scope) => {
			if (defect !== "receipt for refused work") {
				for (const writes of batches)
					for (const write of writes) {
						if (write.type !== "document.copy") continue;
						const changed = writes.some((other) => other.type === "document.retire" && other.id === write.source.id);
						const source = await storage.document(write.source.id, write.source.at, scope);
						const wrongKind = source !== undefined && source.record.kind !== write.record.kind;
						if (
							(defect === "accepted source mutation" && changed) ||
							(defect === "accepted kind mismatch" && wrongKind)
						) {
							injected++;
							return commit(
								batches.map(() => []),
								receive,
								scope,
							);
						}
					}
			}
			const result = await commit(batches, receive, scope);
			if (defect === "receipt for refused work" && result.stored === 0 && "refused" in result) {
				injected++;
				receive(0, seqFromNumber(999));
			}
			return result;
		});
		try {
			const name =
				defect === "receipt for refused work"
					? "receives durable records before resolution and never receives refused writes"
					: "copies stored document bases independently and rejects ambiguous sources";
			const check = createStorageConformance({
				assertions: createExpectAssertions(expect),
				withStorage: (use) => use(storage),
			}).find((check) => check.name === name);
			if (!check) throw new Error("Missing adapter conformance check");
			await expect(check.run()).rejects.toThrow();
			expect(injected).toBe(1);
		} finally {
			fault.mockRestore();
			await storage.close(context);
		}
	},
);

it("the environment conformance helper detects notifications delivered after a watch stops", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-env-conformance-")),
		env = new NodeExecutionEnv({ cwd: directory });
	let notify: ((change: FileChange) => void) | undefined,
		stopped = false,
		lateNotifications = 0;
	const watch = vi.spyOn(env, "watch").mockImplementation(async (_targets, listener) => {
		notify = listener;
		return {
			ok: true,
			value: {
				mode: "polling",
				async stop() {
					stopped = true;
				},
			},
		};
	});
	const writeFile = env.writeFile.bind(env);
	const write = vi.spyOn(env, "writeFile").mockImplementation(async (...args) => {
		const result = await writeFile(...args);
		if (stopped) {
			lateNotifications++;
			notify?.({ kind: "paths", paths: [args[0]] });
		}
		return result;
	});
	try {
		const check = createEnvConformance({ assertions: createExpectAssertions(expect), withEnv: (use) => use(env) }).find(
			(check) => check.name === "watch stops reporting once closed",
		);
		if (!check) throw new Error("Missing watcher conformance check");
		await expect(check.run()).rejects.toThrow();
		expect(lateNotifications).toBe(1);
	} finally {
		write.mockRestore();
		watch.mockRestore();
		await rm(directory, { recursive: true, force: true });
	}
});

it.each(["never", "twice"] as const)("rejects a storage driver that adopts %s", async (defect) => {
	const storage = new MemoryStorage();
	const commit = storage.commit.bind(storage);
	vi.spyOn(storage, "commit").mockImplementation((writes, adopt, ctx) =>
		commit(
			writes,
			(index, seq) => {
				if (defect === "twice") {
					adopt(index, seq);
					adopt(index, seq);
				}
			},
			ctx,
		),
	);
	try {
		const [check] = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		});
		if (check === undefined) throw new Error("Missing storage checks");
		await expect(check.run()).rejects.toThrow();
	} finally {
		vi.restoreAllMocks();
		await storage.close(context);
	}
});

it("rejects a driver that retains old row fields after a root replacement", async () => {
	const storage = new MemoryStorage();
	const read = storage.document.bind(storage);
	vi.spyOn(storage, "document").mockImplementation(async (...args) => {
		const value = await read(...args);
		if (value === undefined || Number(value.value.revision) < 100 || !Array.isArray(value.value.rows)) return value;
		return {
			...value,
			value: {
				...value.value,
				rows: value.value.rows.map((row, index) => {
					if (row === null || typeof row !== "object" || Array.isArray(row)) throw new Error("Expected a stored row");
					return { ...row, stable: String(index) };
				}),
			},
		};
	});
	try {
		const check = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		}).find((check) => check.name === "streams long document tails across root replacement deltas");
		if (check === undefined) throw new Error("Missing root replacement check");
		await expect(check.run()).rejects.toThrow();
	} finally {
		vi.restoreAllMocks();
		await storage.close(context);
	}
});

it("rejects a driver whose later document reads lose their row array", async () => {
	const storage = new MemoryStorage(),
		read = storage.document.bind(storage);
	let currentReads = 0,
		malformedReads = 0;
	const fault = vi.spyOn(storage, "document").mockImplementation(async (...args) => {
		const value = await read(...args);
		if (args[1] !== "current" || value?.value.revision !== 124 || ++currentReads === 1) return value;
		malformedReads++;
		return { ...value, value: { ...value.value, rows: null } };
	});
	try {
		const check = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		}).find((check) => check.name === "streams long document tails across root replacement deltas");
		if (!check) throw new Error("Missing document tail conformance check");
		await expect(check.run()).rejects.toThrow();
		expect(currentReads).toBeGreaterThan(1);
		expect(malformedReads).toBeGreaterThan(0);
	} finally {
		fault.mockRestore();
		await storage.close(context);
	}
});

it("rejects a driver that accepts nonempty commits after closing", async () => {
	const storage = new MemoryStorage();
	const close = storage.close.bind(storage);
	const commit = storage.commit.bind(storage);
	let closed = false;
	vi.spyOn(storage, "close").mockImplementation(async (ctx) => {
		closed = true;
		await close(ctx);
	});
	vi.spyOn(storage, "commit").mockImplementation(async (batches, receive, ctx) => {
		if (closed && batches.some((batch) => batch.length > 0)) {
			receive(0, seqFromNumber(2));
			return { kind: "stored", stored: 1 };
		}
		return commit(batches, receive, ctx);
	});
	try {
		const check = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		}).find((check) => check.name === "rejects every operation after close");
		if (!check) throw new Error("Missing closed-storage check");
		await expect(check.run()).rejects.toThrow();
	} finally {
		vi.restoreAllMocks();
		await storage.close(context);
	}
});

it.each(["sequence after batches", "copy source changed in batch"] as const)(
	"rejects a storage driver that violates %s",
	async (defect) => {
		const storage = new MemoryStorage();
		const commit = storage.commit.bind(storage);
		let afterSeries = false;
		vi.spyOn(storage, "commit").mockImplementation(async (batches, receive, ctx) => {
			const writes =
				defect === "copy source changed in batch"
					? batches.map((batch) =>
							batch.filter(
								(write) =>
									write.type !== "document.change" ||
									!batch.some((other) => other.type === "document.copy" && other.source.id === write.id),
							),
						)
					: batches;
			const result = await commit(writes, (index, seq) => receive(index, afterSeries ? seqFromNumber(1) : seq), ctx);
			if (defect === "sequence after batches" && batches.length > 1) afterSeries = true;
			return result;
		});
		try {
			const check = createStorageConformance({
				assertions: createExpectAssertions(expect),
				withStorage: (use) => use(storage),
			}).find((check) =>
				check.name.startsWith(defect === "sequence after batches" ? "stores ordered batches" : "copies the state left"),
			);
			if (!check) throw new Error("Missing batch conformance check");
			await expect(check.run()).rejects.toThrow();
		} finally {
			await storage.close(context);
		}
	},
);

it.each([
	"checkpoint attempt",
	"structured task result",
	"cursor round trip",
	"descending continuation",
	"document base ownership",
	"document delta ownership",
	"document read ownership",
] as const)("rejects a storage driver that violates %s", async (defect) => {
	const storage = new MemoryStorage();
	try {
		if (defect === "checkpoint attempt" || defect === "structured task result") {
			const read = storage.task.bind(storage);
			vi.spyOn(storage, "task").mockImplementation(async (...args) => {
				const task = await read(...args);
				if (!task) return task;
				const state = task.state;
				if (defect === "checkpoint attempt" && state.status === "running") {
					const checkpoint = state.checkpoint;
					if (checkpoint === null || typeof checkpoint !== "object" || Array.isArray(checkpoint)) return task;
					const { attempt: _attempt, ...rest } = checkpoint;
					return { ...task, state: { ...state, checkpoint: rest } };
				}
				if (
					defect === "structured task result" &&
					state.status === "terminal" &&
					state.outcome.status === "completed"
				) {
					const { memos: _memos, ...record } = task;
					return { ...record, state: { ...state, outcome: { ...state.outcome, result: {} } } };
				}
				return task;
			});
		} else if (defect === "cursor round trip" || defect === "descending continuation") {
			const scan = storage.scanTasks.bind(storage);
			const issued = new WeakSet<object>();
			vi.spyOn(storage, "scanTasks").mockImplementation(async (query, limit, cursor, ctx) => {
				if (
					cursor !== undefined &&
					(defect === "cursor round trip" ? !issued.has(cursor) : query.order === "descending")
				)
					throw new Error("Driver cannot continue cursor");
				const page = await scan(query, limit, cursor, ctx);
				if (page.next) issued.add(page.next);
				return page;
			});
		} else {
			const commit = storage.commit.bind(storage);
			const document = storage.document.bind(storage);
			const bases = new Map<DocumentId, { at: Seq; value: JsonObject }>();
			const changes = new Map<DocumentId, { at: Seq; inserted: readonly JsonValue[] }>();
			const reads = new Map<string, StoredDocument>();
			vi.spyOn(storage, "commit").mockImplementation(async (...args) => {
				const receipts = new Map<number, Seq>();
				const result = await commit(
					args[0],
					(index, seq) => {
						receipts.set(index, seq);
						args[1](index, seq);
					},
					args[2],
				);
				for (const [index, batch] of args[0].entries())
					for (const write of batch) {
						const at = receipts.get(index)!;
						if (write.type === "document.create") bases.set(write.record.id, { at, value: write.content.value });
						if (write.type === "document.change" && write.content.kind === "delta")
							for (const op of write.content.ops)
								if (op[0] === "p" && op[1][0] === "items") changes.set(write.id, { at, inserted: op[4] });
					}
				return result;
			});
			vi.spyOn(storage, "document").mockImplementation(async (...args) => {
				const value = await document(...args);
				if (!value) return value;
				if (defect === "document read ownership") {
					const key = JSON.stringify([args[0], value.version, value.value]);
					const previous = reads.get(key);
					if (previous) return previous;
					reads.set(key, value);
					return value;
				}
				const base = bases.get(args[0]);
				if (defect === "document base ownership" && args[1] === base?.at) return { ...value, value: base.value };
				const change = changes.get(args[0]);
				if (defect === "document delta ownership" && args[1] === change?.at && change.inserted.length > 1) {
					const items = value.value.items;
					if (!Array.isArray(items)) throw new Error("Expected stored items");
					return { ...value, value: { ...value.value, items: [...items, ...change.inserted.slice(1)] } };
				}
				return value;
			});
		}
		const prefix = defect.startsWith("document ")
			? "reconstructs rewindable"
			: defect === "checkpoint attempt" || defect === "structured task result"
				? "replaces complete task records"
				: "scans tables in either";
		const test = createStorageConformance({
			assertions: createExpectAssertions(expect),
			withStorage: (use) => use(storage),
		}).find((test) => test.name.startsWith(prefix));
		if (!test) throw new Error("Missing storage check");
		await expect(test.run()).rejects.toThrow();
	} finally {
		await storage.close(context);
	}
});
