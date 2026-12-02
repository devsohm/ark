/// <reference lib="dom" />
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { defineDoc } from "../../src/documents.ts";
import { createSession } from "../../src/session/session.ts";
import { IndexedDbStorage } from "../../src/storage/indexeddb.ts";

async function run() {
	const Progress = defineDoc({
		kind: "browser-progress",
		scope: "conversation",
		history: "latest",
		fork: "initial",
		version: 1,
		initial: () => ({ count: 0 }),
		checkpointWhen: () => false,
	});
	const database = "ark-browser-session";
	const storage = await IndexedDbStorage.open(database);
	const session = createSession(storage, { documentRetentionMs: 1 });
	const stored = Promise.withResolvers<void>();
	let storedCommits = 0;
	try {
		const conversationId = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await tx.doc(Progress, conversation.id);
			return conversation.id;
		}, context);
		const observation = session.observeCommits({
			advance() {
				storedCommits++;
				stored.resolve();
			},
			end() {},
		});
		try {
			await session.commit(
				async (tx) => {
					(await tx.doc(Progress, conversationId)).count = 7;
				},
				context,
				{ persistence: { kind: "deferred", withinMs: 15 } },
			);
			const beforeDeadline = storedCommits;
			const preview = await session.snapshot(Progress, conversationId, context);
			await stored.promise;
			const record = await storage.findDocument(
				{ kind: Progress.definition.kind, scope: { kind: "conversation", conversationId } },
				"current",
				context,
			);
			if (!record) throw new Error("The browser database lost its document record");
			const durable = await storage.document(record.id, "current", context);
			await session.close(context);
			const reopened = createSession(await IndexedDbStorage.open(database), { documentRetentionMs: 1 });
			try {
				return {
					beforeDeadline,
					storedCommits,
					preview,
					durable: durable?.value,
					restored: await reopened.snapshot(Progress, conversationId, context),
					closed: await session.closed,
				};
			} finally {
				await reopened.close(context);
			}
		} finally {
			observation.detach();
		}
	} finally {
		await session.close(context);
	}
}

void run()
	.then(
		(value) => ({ value }),
		(error: unknown) => ({ error: String(error) }),
	)
	.then((result) => {
		const encoded = JSON.stringify({ ...result, coverage: Reflect.get(globalThis, "__VITEST_COVERAGE__") });
		const bytes = new TextEncoder().encode(encoded);
		let binary = "";
		for (let offset = 0; offset < bytes.length; offset += 16_384)
			binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384));
		const output = document.getElementById("result");
		if (!output) throw new Error("The browser test result element is missing");
		output.textContent = btoa(binary);
	});
