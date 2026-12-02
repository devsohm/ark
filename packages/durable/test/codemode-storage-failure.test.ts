import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@ark/ai";
import { InlineCodemodeSandbox, loadQuickJSWasm } from "@ark/codemode";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, it } from "vitest";
import { CodemodeJournalDoc, CodemodeRunDoc } from "../src/codemode/codemode.ts";
import { createCodemodeExtension } from "../src/codemode/index.ts";
import { createRegistry, Runtime, MemoryStorage, type CommitResult, type DocumentId } from "../src/index.ts";

it.each(["fingerprint", "call-admission", "delivery"] as const)(
	"a refused %s checkpoint stops the script before its next effect",
	async (phase) => {
		const failure = new Error(`Storage refused ${phase}`);
		const targetKind = phase === "fingerprint" ? CodemodeRunDoc.definition.kind : CodemodeJournalDoc.definition.kind;
		class RefusingStorage extends MemoryStorage {
			armed = phase !== "delivery";
			refusals = 0;
			private target: DocumentId | undefined;
			override async commit(...args: Parameters<MemoryStorage["commit"]>): Promise<CommitResult> {
				const [batches, receive, call] = args;
				if (
					this.armed &&
					batches.some((writes) => writes.some((write) => write.type === "document.change" && write.id === this.target))
				) {
					this.armed = false;
					this.refusals++;
					return { kind: "refused", stored: 0, refused: failure };
				}
				return super.commit(
					batches,
					(index, seq) => {
						for (const write of batches[index])
							if (write.type === "document.create" && write.record.kind === targetKind) this.target = write.record.id;
						receive(index, seq);
					},
					call,
				);
			}
		}
		const storage = new RefusingStorage(),
			models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry(),
			seen: string[] = [];
		models.setProvider(provider.provider);
		const sandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() });
		registry.install(
			createCodemodeExtension({
				sandbox,
				models: false,
				globals: [
					{
						name: "first",
						async execute() {
							seen.push("first");
							storage.armed = true;
							return 7;
						},
					},
					{
						name: "second",
						async execute() {
							seen.push("second");
							return 9;
						},
					},
				],
			}),
		);
		const runtime = await Runtime.open(storage, { models, registry }, context);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			provider.setResponses([
				fauxAssistantMessage([fauxToolCall("codemode", { code: "await first(); await second();" })], {
					stopReason: "toolUse",
				}),
			]);
			await conversation.submit({ type: "input", content: "Run the script" }, context);
			expect(await runtime.closed).toEqual({ kind: "failed", error: failure });
			expect(storage.refusals).toBe(1);
			expect(seen).toEqual(phase === "delivery" ? ["first"] : []);
			await expect(runtime.close(context)).resolves.toBeUndefined();
		} finally {
			await runtime.close(context).catch(() => {});
			await sandbox.close();
		}
	},
);
