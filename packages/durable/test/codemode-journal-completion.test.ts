import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@ark/ai";
import { CodemodeSandboxBase } from "@ark/codemode/portable";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createCodemodeExtension } from "../src/codemode/index.ts";
import {
	createRegistry,
	Runtime,
	MemoryStorage,
	ToolResultEntry,
	type DocumentId,
	type StorageWrite,
} from "../src/index.ts";

test("a sandbox ending while its call journal is published receives no late result", async () => {
	let finish: (() => void) | undefined;
	const delivered: number[] = [],
		stored: number[] = [];
	class Storage extends MemoryStorage {
		last: readonly StorageWrite[] = [];
		journal: DocumentId | undefined;
		armed = true;
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			this.last = args[0].flat();
			for (const write of this.last)
				if (write.type === "document.create" && write.record.kind === "ark.codemode.journal")
					this.journal = write.record.id;
			return super.commit(...args);
		}
		publishing(publish: () => void) {
			const id = this.journal;
			if (id === undefined || !this.last.some((write) => write.type === "document.change" && write.id === id)) {
				publish();
				return;
			}
			void this.document(id, "current", context).then((document) => {
				const entries = document?.value.entries;
				if (this.armed && Array.isArray(entries) && entries.length > 0) {
					this.armed = false;
					stored.push(entries.length);
					finish?.();
				}
				publish();
			});
		}
	}
	const sandbox = new CodemodeSandboxBase({}, (_data, events) => {
		finish = () =>
			events.message({ type: "done", ok: true, value: JSON.stringify("Finished without waiting"), writes: "[]" });
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "delivery-test-v1" });
			events.message({ type: "call", id: 1, target: "global", name: "independent", args: "{}" });
			events.message({ type: "idle", seq: 0, issued: 1 });
		});
		return {
			async stop() {},
			post(message) {
				delivered.push(message.id);
			},
		};
	});
	const models = createModels(),
		provider = fauxProvider(),
		registry = createRegistry(),
		storage = new Storage();
	models.setProvider(provider.provider);
	registry.install(
		createCodemodeExtension({
			sandbox,
			models: false,
			globals: [
				{
					name: "independent",
					async execute() {
						return 7;
					},
				},
			],
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("codemode", { code: "independent(); return 'Finished without waiting';" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Finished"),
	]);
	const runtime = await Runtime.open(
		storage,
		{ models, registry, settings: { compaction: { enabled: false } } },
		context,
	);
	try {
		const conversation = await runtime.root(context, {
			agent: { model: { provider: provider.provider.id, modelId: provider.getModel().id } },
		});
		expect(
			await (
				await conversation.submit({ type: "input", content: "Finish without waiting for the call result" }, context)
			).wait(context),
		).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		const result = (await conversation.entries({}, 100, undefined, context)).items.find(ToolResultEntry.is);
		expect(result?.model?.[0]).toMatchObject({
			role: "toolResult",
			isError: false,
			content: expect.arrayContaining([{ type: "text", text: "Finished without waiting" }]),
		});
		expect(stored).toEqual([1]);
		expect(delivered).toEqual([]);
	} finally {
		await runtime.close(context);
		await sandbox.close();
	}
});
