import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@ark/ai";
import { CodemodeSandboxBase } from "@ark/codemode/portable";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createCodemodeExtension } from "../src/codemode/index.ts";
import { createRegistry, Runtime, MemoryStorage, ToolResultEntry, type DocumentId } from "../src/index.ts";

test("an acknowledgment outside the journal cannot create invented completed calls", async () => {
	class Storage extends MemoryStorage {
		journal: DocumentId | undefined;
		sizes: number[] = [];
		override async commit(...args: Parameters<MemoryStorage["commit"]>): ReturnType<MemoryStorage["commit"]> {
			for (const write of args[0].flat())
				if (write.type === "document.create" && write.record.kind === "ark.codemode.journal")
					this.journal = write.record.id;
			const result = await super.commit(...args);
			if (this.journal !== undefined) {
				const document = await this.document(this.journal, "current", context);
				if (Array.isArray(document?.value.entries)) this.sizes.push(document.value.entries.length);
			}
			return result;
		}
	}
	const posted: number[] = [];
	let calls = 0;
	const sandbox = new CodemodeSandboxBase({}, (_data, events) => {
		queueMicrotask(() => {
			events.message({ type: "started", fingerprint: "unexpected-ack-v1" });
			events.message({ type: "idle", seq: 100, issued: 0 });
			events.message({ type: "call", id: 1, target: "global", name: "one", args: "{}" });
			events.message({ type: "idle", seq: 0, issued: 1 });
		});
		return {
			async stop() {},
			post(message) {
				posted.push(message.id);
				events.message({ type: "done", ok: true, value: JSON.stringify(7), writes: "[]" });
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
					name: "one",
					async execute() {
						calls++;
						return 7;
					},
				},
			],
		}),
	);
	provider.setResponses([
		fauxAssistantMessage([fauxToolCall("codemode", { code: "return await one();" })], { stopReason: "toolUse" }),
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
			await (await conversation.submit({ type: "input", content: "Run exactly one call" }, context)).wait(context),
		).toMatchObject({ status: "done" });
		await runtime.waitForIdle(context);
		const result = (await conversation.entries({}, 100, undefined, context)).items.find(ToolResultEntry.is);
		expect(result?.model?.[0]).toMatchObject({
			role: "toolResult",
			isError: false,
			content: expect.arrayContaining([{ type: "text", text: "7" }]),
		});
		expect(calls).toBe(1);
		expect(posted).toEqual([1]);
		if (storage.journal === undefined) throw new Error("Missing call journal");
		expect(storage.sizes).toContain(1);
		expect(Math.max(...storage.sizes)).toBe(1);
	} finally {
		await runtime.close(context);
		await sandbox.close();
	}
});
