import { expect, test } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { SessionFailed } from "../src/errors.ts";
import { idFromNumber, seqFromNumber } from "../src/identifiers.ts";
import { Writer, type PartSpec, type WriterHost } from "../src/session/commit-writer.ts";

function setup() {
	let failure: { error: unknown } | undefined;
	const published: number[] = [],
		discarded: number[] = [],
		calls: number[][] = [];
	const host: WriterHost = {
		async commit(batches, receive) {
			calls.push(batches.map((writes) => writes.length));
			for (const index of batches.keys()) receive(index, seqFromNumber(index + 1));
			return { kind: "stored", stored: batches.length };
		},
		stored() {},
		publishing(publish) {
			publish();
		},
		failure: () => failure,
		fail(error) {
			failure ??= { error };
		},
		report() {},
	};
	const writer = new Writer(host);
	const spec = (index: number, held = false): PartSpec => ({
		index,
		writes: held ? undefined : [{ type: "conversation", value: { id: idFromNumber(index + 1) } }],
		keys: [`record:${index}`],
		context,
		publish() {
			published.push(index);
		},
		discard() {
			discarded.push(index);
		},
	});
	return { host, writer, spec, published, discarded, calls };
}

test("a session failure while storage is in flight prevents publication and opens waiting readers", async () => {
	const { host, writer, spec, published, discarded } = setup();
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		failure = new Error("The session failed before storage settled");
	const commit = host.commit;
	host.commit = async (...args) => {
		const result = await commit(...args);
		entered.resolve();
		await release.promise;
		return result;
	};
	const part = writer.admit(spec(0)),
		gate = writer.gate("record:0");
	const rejected = expect(part.outcome).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
	await entered.promise;
	host.fail(failure, 0, []);
	release.resolve();
	await rejected;
	await gate;
	expect(published).toEqual([]);
	expect(discarded).toEqual([0]);
	expect(writer.unpublished).toBe(0);
	expect(writer.drained()).toBeUndefined();
});

test("a rejected group gives writing parts their own error and held parts the session failure", async () => {
	const { host, writer, spec, published, discarded, calls } = setup();
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		failure = new Error("The grouped storage operation rejected");
	const commit = host.commit;
	let first = true;
	host.commit = async (...args) => {
		if (!first) {
			calls.push(args[0].map((writes) => writes.length));
			throw failure;
		}
		first = false;
		const result = await commit(...args);
		entered.resolve();
		await release.promise;
		return result;
	};
	const firstPart = writer.admit(spec(0));
	await entered.promise;
	const parts = [writer.admit(spec(1)), writer.admit(spec(2, true)), writer.admit(spec(3))],
		gates = parts.map((_, index) => writer.gate(`record:${index + 1}`)),
		outcomes = Promise.allSettled(parts.map((part) => part.outcome));
	release.resolve();
	await firstPart.outcome;
	const settled = await outcomes;
	expect(settled).toEqual([
		{ status: "rejected", reason: failure },
		{ status: "rejected", reason: expect.any(SessionFailed) },
		{ status: "rejected", reason: failure },
	]);
	expect(settled[1]).toMatchObject({ reason: { cause: failure } });
	await Promise.all(gates);
	expect(published).toEqual([0]);
	expect(discarded).toEqual([1, 2, 3]);
	expect(calls).toEqual([[1], [1, 1]]);
	expect(writer.unpublished).toBe(0);
	expect(writer.drained()).toBeUndefined();
});

test("an own observer failure preserves the durable publication and fails subsequent work", async () => {
	const { writer, spec, published, discarded } = setup();
	const failure = new Error("The publication observer failed"),
		first = spec(0),
		part = writer.admit({
			...first,
			publish(seq) {
				first.publish(seq);
				return { kind: "listener", error: failure };
			},
		});
	await expect(part.outcome).resolves.toBeUndefined();
	await expect(writer.admit(spec(1)).outcome).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
	expect(published).toEqual([0]);
	expect(discarded).toEqual([1]);
	expect(writer.unpublished).toBe(0);
});

test("an external failure during publication preserves the value but rejects the commit's outcome", async () => {
	const { host, writer, spec, published, discarded } = setup();
	const failure = new Error("Another session operation failed during publication"),
		first = spec(0),
		part = writer.admit({
			...first,
			publish(seq) {
				first.publish(seq);
				host.fail(failure, 0, []);
			},
		});
	await expect(part.outcome).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
	expect(published).toEqual([0]);
	expect(discarded).toEqual([]);
	expect(writer.unpublished).toBe(0);
	expect(writer.drained()).toBeUndefined();
});
