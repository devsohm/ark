import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context, type Context } from "@ark/core/context";
import { expect, it } from "vitest";
import { createRegistry, Runtime, MemoryStorage } from "../src/index.ts";

it.each(["conversation", "graph"] as const)(
	"captures the %s watch cancellation signal once after attachment",
	async (kind) => {
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ models: createModels(), registry: createRegistry() },
			context,
		);
		try {
			const conversation = await runtime.root(context);
			const hold = kind === "graph" ? await runtime.watchTaskGraph(context) : await conversation.watch(context);
			const controller = new AbortController();
			let reads = 0;
			const expectedReads = 2;
			const invocation: Context = {
				get abortSignal() {
					return ++reads <= expectedReads ? controller.signal : undefined;
				},
				telemetry: context.telemetry,
				value: context.value.bind(context),
				toString: () => context.toString(),
			};
			const watch = kind === "graph" ? await runtime.watchTaskGraph(invocation) : await conversation.watch(invocation);
			try {
				expect(reads).toBe(expectedReads);
				controller.abort();
				await expect(watch.closed).resolves.toEqual({ kind: "aborted" });
			} finally {
				await watch.stop();
				await hold.stop();
			}
		} finally {
			await runtime.close(context);
		}
	},
);
