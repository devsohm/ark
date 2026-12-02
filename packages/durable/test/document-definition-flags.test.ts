import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createSession, defineDoc, MemoryStorage } from "../src/index.ts";

test("a singleton definition ignores additional family metadata unless it is the literal true flag", async () => {
	const definition = {
		kind: "singleton-metadata",
		version: 1,
		scope: "session" as const,
		family: "application grouping",
		initial: () => ({ count: 1 }),
		checkpointWhen: () => false,
	};
	const token = defineDoc(definition),
		session = createSession(new MemoryStorage());
	try {
		await session.commit(async (tx) => {
			(await tx.doc(token)).count++;
		}, context);
		expect(await session.snapshot(token, context)).toEqual({ count: 2 });
	} finally {
		await session.close(context);
	}
});
