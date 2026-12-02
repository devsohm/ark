import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, Runtime, MemoryStorage, type ConversationWindow } from "../src/index.ts";

test.each([
	{ method: "watch", invalid: "min" },
	{ method: "watch", invalid: "max" },
	{ method: "observe", invalid: "min" },
	{ method: "observe", invalid: "max" },
] as const)("$method validates $invalid before reading the next window setting", async ({ method, invalid }) => {
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: createRegistry() },
		context,
	);
	let laterReads = 0;
	const laterSetting = () => {
		laterReads++;
		throw new Error("A later setting must not hide the invalid bound");
	};
	const window: ConversationWindow =
		invalid === "min"
			? {
					min: 0,
					get max(): number {
						return laterSetting();
					},
				}
			: {
					min: 1,
					max: 0,
					get from(): never {
						return laterSetting();
					},
				};
	try {
		const root = await runtime.root(context);
		const pending =
			method === "watch"
				? root.watch(context, window)
				: runtime.observeConversation(root.id, { advance() {}, end() {} }, context, window);
		await expect(pending).rejects.toBeInstanceOf(RangeError);
		expect(laterReads).toBe(0);
		const entry = await root.commit((tx) => tx.appendEntry(root.id, { kind: "message" }), context);
		if (method === "watch") {
			const current = await root.watch(context, { min: 1 });
			try {
				expect(current.value.entries.map((value) => value.id)).toEqual([entry.id]);
			} finally {
				await current.stop();
			}
		} else {
			const current = await runtime.observeConversation(root.id, { advance() {}, end() {} }, context, { min: 1 });
			try {
				expect(current.value.entries.map((value) => value.id)).toEqual([entry.id]);
			} finally {
				current.detach();
			}
		}
	} finally {
		await runtime.close(context);
	}
});
