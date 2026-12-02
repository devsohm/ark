import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { SessionFailed } from "../src/errors.ts";
import { idFromNumber, seqFromNumber } from "../src/identifiers.ts";
import { Writer, type WriterHost } from "../src/session/commit-writer.ts";

function setup() {
	let failure: { error: unknown } | undefined,
		sequence = 0;
	const published: number[] = [],
		discarded: number[] = [],
		failures: unknown[] = [];
	const host: WriterHost = {
		async commit(batches, receive) {
			for (const index of batches.keys()) receive(index, seqFromNumber(++sequence));
			return { kind: "stored", stored: batches.length };
		},
		stored() {},
		publishing(publish) {
			publish();
		},
		failure: () => failure,
		fail(error) {
			failure ??= { error };
			failures.push(error);
		},
		report() {},
	};
	const writer = new Writer(host);
	const admit = (index: number) =>
		writer.admit({
			index,
			writes: [{ type: "conversation", value: { id: idFromNumber(index + 1) } }],
			keys: [`conversation:${index}`],
			context,
			publish() {
				published.push(index);
			},
			discard() {
				discarded.push(index);
			},
		});
	return { writer, host, admit, published, discarded, failures };
}

test.each(["failure lookup", "publication scope", "record adoption"] as const)(
	"a thrown %s settles the commit and opens its dependency gate",
	async (point) => {
		const { writer, host, admit, published, discarded, failures } = setup();
		const failure = new Error(`${point} failed`);
		if (point === "failure lookup") {
			const lookup = host.failure;
			let first = true;
			host.failure = () => {
				if (first) {
					first = false;
					throw failure;
				}
				return lookup();
			};
		} else if (point === "publication scope")
			host.publishing = () => {
				throw failure;
			};
		else
			host.stored = () => {
				throw failure;
			};
		const part = admit(0),
			gate = writer.gate("conversation:0");
		expect(gate).toBeDefined();
		const [outcome] = await Promise.allSettled([part.outcome]);
		if (outcome.status !== "rejected") throw new Error("A failed writer resolved its commit");
		if (point === "record adoption") expect(outcome.reason).toBe(failure);
		else {
			expect(outcome.reason).toBeInstanceOf(SessionFailed);
			expect(outcome.reason.cause).toBe(failure);
		}
		await gate;
		expect(writer.unpublished).toBe(0);
		expect(writer.drained()).toBeUndefined();
		expect(published).toEqual([]);
		expect(discarded).toEqual(point === "record adoption" ? [] : [0]);
		expect(failures).toEqual([failure]);
	},
);

test("a writer that has failed refuses newly admitted work without another storage call", async () => {
	const { writer, host, admit, discarded } = setup();
	const failure = new Error("Storage failed");
	let calls = 0;
	host.commit = async () => {
		calls++;
		throw failure;
	};
	await expect(admit(0).outcome).rejects.toBe(failure);
	await expect(admit(1).outcome).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
	expect(calls).toBe(1);
	expect(discarded).toEqual([0, 1]);
	expect(writer.unpublished).toBe(0);
});

test("an unexpected later publication failure preserves earlier outcomes and releases the group", async () => {
	const { writer, host, admit, published, discarded, failures } = setup();
	const commit = host.commit,
		entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let calls = 0,
		publications = 0;
	host.commit = async (...args) => {
		const result = await commit(...args);
		if (++calls === 1) {
			entered.resolve();
			await release.promise;
		}
		return result;
	};
	const failure = new Error("Later publication failed");
	host.publishing = (publish) => {
		if (++publications === 3) throw failure;
		publish();
	};
	const first = admit(0);
	await entered.promise;
	const second = admit(1),
		third = admit(2),
		drained = writer.drained();
	release.resolve();
	const outcomes = await Promise.allSettled([first.outcome, second.outcome, third.outcome]);
	expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
	expect(outcomes[2]).toMatchObject({ reason: { name: "SessionFailed", cause: failure } });
	await drained;
	expect(published).toEqual([0, 1]);
	expect(discarded).toEqual([2]);
	expect(failures).toEqual([failure]);
	expect(writer.unpublished).toBe(0);
	expect(writer.drained()).toBeUndefined();
});
