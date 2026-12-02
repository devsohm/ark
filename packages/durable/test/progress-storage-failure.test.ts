import { createAssistantMessageEventStream, createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test, vi } from "vitest";
import { createRegistry, Runtime, LiveDoc, MemoryStorage } from "../src/index.ts";
import { nativeTimer } from "../src/tasks/timers.ts";

test("a queued provider preview cannot publish when the preceding storage write is refused", async () => {
	const entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		flushed = Promise.withResolvers<void>(),
		failure = new Error("The database refused the preceding write");
	class Storage extends MemoryStorage {
		armed = false;
		closes = 0;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			if (!this.armed) return super.commit(...args);
			this.armed = false;
			entered.resolve();
			await release.promise;
			return { kind: "refused", stored: 0, refused: failure };
		}
		override async close(ctx: Parameters<MemoryStorage["close"]>[0]) {
			this.closes++;
			await super.close(ctx);
		}
	}
	const storage = new Storage(),
		models = createModels(),
		provider = fauxProvider(),
		stream = createAssistantMessageEventStream();
	let requests = 0,
		previewPending = false;
	models.setProvider({
		...provider.provider,
		streamSimple(_model, _transcript, options) {
			requests++;
			options?.signal?.addEventListener(
				"abort",
				() => stream.end(fauxAssistantMessage("", { stopReason: "aborted" })),
				{ once: true },
			);
			return stream;
		},
	});
	const runtime = await Runtime.open(
		storage,
		{
			models,
			registry: createRegistry(),
			settings: { compaction: { enabled: false }, progress: { partialIntervalMs: 0 } },
			setTimer(callback, delay, options) {
				return nativeTimer(
					() => {
						callback();
						if (previewPending && delay === 0 && !options.background) flushed.resolve();
					},
					delay,
					options,
				);
			},
		},
		context,
	);
	let write: Promise<unknown> | undefined;
	try {
		const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
		await conversation.submit({ type: "input", content: "Keep the preview behind durable commits" }, context);
		await vi.waitFor(() => expect(requests).toBe(1));
		const previews: unknown[] = [];
		const observation = await runtime.observeDoc(
			LiveDoc,
			conversation.id,
			{
				advance(frame) {
					if (frame.kind === "value" && frame.value.generation?.message) previews.push(frame.value.generation.message);
				},
				end() {},
			},
			context,
		);
		try {
			storage.armed = true;
			write = runtime.commit((tx) => tx.appendEntry(conversation.id, { kind: "pending-write" }), context);
			const rejected = expect(write).rejects.toBe(failure);
			await entered.promise;
			previewPending = true;
			stream.push({ type: "text_start", contentIndex: 0, partial: fauxAssistantMessage("Uncommitted preview") });
			await flushed.promise;
			expect(previews).toEqual([]);
			release.resolve();
			await rejected;
			expect(await runtime.closed).toEqual({ kind: "failed", error: failure });
			expect(previews).toEqual([]);
			expect(requests).toBe(1);
			expect(storage.closes).toBe(1);
		} finally {
			observation?.detach();
		}
	} finally {
		release.resolve();
		stream.end(fauxAssistantMessage("Closed"));
		await Promise.allSettled([write]);
		await runtime.close(context);
	}
});
