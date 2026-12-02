import assert from "node:assert/strict";
import { constants } from "node:buffer";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const { openNodeJsonlStorage } = await import(pathToFileURL(join(root, "packages/durable/src/storage/jsonl/node.ts")));
const { BACKGROUND_CONTEXT: context } = await import(pathToFileURL(join(root, "packages/core/src/context/index.ts")));
const directory = await mkdtemp(join(tmpdir(), "ark-json-encoding-"));
let storage = await openNodeJsonlStorage(directory, context);
try {
	const acknowledgments = [];
	await storage.commit(
		[[{ type: "conversation", value: { id: 1 } }]],
		(_index, seq) => acknowledgments.push(seq),
		context,
	);
	const before = await readFile(join(directory, "main.jsonl"), "utf8");
	const oversizedId = await storage.mintId();
	await assert.rejects(
		storage.commit(
			[
				[
					{
						type: "entry",
						value: {
							id: oversizedId,
							conversationId: 1,
							kind: "message",
							data: { value: "\u0000".repeat(Math.floor(constants.MAX_STRING_LENGTH / 6) + 1) },
						},
					},
				],
			],
			(_index, seq) => acknowledgments.push(seq),
			context,
		),
		{ name: "RangeError" },
	);
	assert.deepEqual(acknowledgments, [1]);
	assert.equal(await readFile(join(directory, "main.jsonl"), "utf8"), before);
	assert.equal(await storage.entry(1, oversizedId, context), undefined);
	const nextId = await storage.mintId();
	const small = { id: nextId, conversationId: 1, kind: "message", data: { value: "small" } };
	await storage.commit([[{ type: "entry", value: small }]], (_index, seq) => acknowledgments.push(seq), context);
	assert.deepEqual(acknowledgments, [1, 2]);
	await storage.close(context);
	storage = await openNodeJsonlStorage(directory, context);
	assert.equal(await storage.entry(1, oversizedId, context), undefined);
	assert.deepEqual((await storage.entry(1, nextId, context)).entry, small);
	console.log("json-encoding-boundary: passed");
} finally {
	await storage.close(context);
	await rm(directory, { recursive: true, force: true });
}
