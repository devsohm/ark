import { DurableObject } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { DurableObjectSqliteDatabase } from "@ark/core/sqlite/cloudflare";
import { createSession, defineDoc, Runtime, createRegistry, defineTool, ToolResultEntry } from "@ark/durable";
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, Type } from "@ark/ai";
import { openDurableObjectSqliteStorage } from "@ark/durable/storage/sqlite/cloudflare";
import { createInlineCodemodeSandbox, CodemodeSandboxDurableObject } from "@ark/codemode/cloudflare";
import { RemoteCodemodeSandbox } from "@ark/codemode/portable";
import { createCloudflarePhotonImages } from "@ark/durable/images/cloudflare";
import { PhotonImage } from "@silvia-odwyer/photon/photon_rs.js";
const coverage = () => ({
	context: (globalThis.__ARK_COVERAGE_CONTEXT__ ??= crypto.randomUUID()),
	data: globalThis.__VITEST_COVERAGE__ ?? {},
});
export class Sandbox extends CodemodeSandboxDurableObject {
	fetch() {
		return Response.json(coverage());
	}
}
const Counter = defineDoc({
	checkpointWhen: () => false,
	kind: "runtime.counter",
	scope: "session",
	version: 1,
	initial: () => ({ count: 0 }),
});
export class State extends DurableObject {
	async fetch(request) {
		if (new URL(request.url).pathname === "/coverage") return Response.json(coverage());
		const processor = createCloudflarePhotonImages();
		const original = new PhotonImage(new Uint8Array(32 * 16 * 4).fill(255), 32, 16);
		let images;
		try {
			const bytes = original.get_bytes();
			const unchanged = await processor.prepare(bytes, "image/png", { maxWidth: 32, maxHeight: 16, maxBytes: 10000 });
			const resized = await processor.prepare(bytes, "image/png", { maxWidth: 8, maxHeight: 8, maxBytes: 10000 });
			const decoded = PhotonImage.new_from_byteslice(Buffer.from(resized.data, "base64"));
			try {
				images = {
					unchanged: unchanged.data === Buffer.from(bytes).toString("base64"),
					width: decoded.get_width(),
					height: decoded.get_height(),
					mimeType: resized.mimeType,
				};
			} finally {
				decoded.free();
			}
		} finally {
			original.free();
		}
		const db = new DurableObjectSqliteDatabase(this.ctx.storage);
		await db.exec("CREATE TABLE IF NOT EXISTS checks (id INTEGER PRIMARY KEY, value TEXT)");
		await db.run("DELETE FROM checks");
		let expired;
		let inserted;
		await db.transaction(async (tx) => {
			expired = tx;
			inserted = await tx.runCounted("INSERT INTO checks VALUES (?,?)", 1, "committed");
		});
		let rejected = false;
		try {
			await expired.get("SELECT * FROM checks");
		} catch {
			rejected = true;
		}
		try {
			await db.transaction(async (tx) => {
				await tx.run("INSERT INTO checks VALUES (?,?)", 2, "rolled back");
				throw new Error("rollback");
			});
		} catch {}
		const rows = await db.all("SELECT * FROM checks ORDER BY id");
		const changed = await db.runCounted("UPDATE checks SET value = ? WHERE id = ?", "committed", 1);
		const bytes = Buffer.alloc(8);
		bytes.set([9, 8, 1, 2, 3, 7, 6, 5]);
		const binary = await db.get(
			"SELECT hex(?) AS typed, hex(?) AS buffer",
			new Uint8Array(bytes).subarray(2, 5),
			bytes.subarray(2, 5),
		);
		const binaryRead = await db.get("SELECT ? AS bytes", new Uint8Array([1, 2, 3]));
		const integers = await db.get(
			"SELECT ? AS lower, ? AS upper",
			BigInt(Number.MIN_SAFE_INTEGER),
			BigInt(Number.MAX_SAFE_INTEGER),
		);
		let precisionErrors = 0;
		for (const value of [BigInt(Number.MIN_SAFE_INTEGER) - 1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) {
			try {
				await db.get("SELECT ? AS value", value);
			} catch (error) {
				if (!(error instanceof RangeError)) throw error;
				precisionErrors++;
			}
		}
		const defaultSession = createSession(await openDurableObjectSqliteStorage(this.ctx.storage));
		const defaultCount = await defaultSession.commit(async (tx) => ++(await tx.doc(Counter)).count, context);
		await defaultSession.close(context);
		const reopenedDefault = createSession(await openDurableObjectSqliteStorage(this.ctx.storage));
		const defaultRestored = (await reopenedDefault.snapshot(Counter, context)).count;
		await reopenedDefault.close(context);
		let session = createSession(await openDurableObjectSqliteStorage(this.ctx.storage, { prefix: "runtime" }));
		const count = await session.commit(async (tx) => {
			const doc = await tx.doc(Counter);
			return ++doc.count;
		}, context);
		await session.close(context);
		session = createSession(await openDurableObjectSqliteStorage(this.ctx.storage, { prefix: "runtime" }));
		const restored = (await session.snapshot(Counter, context)).count;
		await session.close(context);
		const vm = createInlineCodemodeSandbox({ tools: [{ name: "twice", execute: (args) => args * 2 }] });
		let script;
		try {
			script = await vm.execute('const x=await tools.twice(21);text(x);store("done",true);return x;');
		} finally {
			await vm.close();
		}
		const defaultVm = createInlineCodemodeSandbox();
		let defaultScript;
		try {
			defaultScript = await defaultVm.execute("return 41;");
		} finally {
			await defaultVm.close();
		}
		const remote = new RemoteCodemodeSandbox({
			remote: () => this.env.SANDBOX.getByName("test"),
			tools: [{ name: "twice", execute: (args) => args * 2 }],
		});
		let remoteScript;
		try {
			remoteScript = await remote.execute("return await tools.twice(21);");
		} finally {
			await remote.close();
		}
		const models = createModels(),
			faux = fauxProvider(),
			registry = createRegistry(),
			reports = [];
		models.setProvider(faux.provider);
		registry.install({
			name: "math",
			tools: [
				defineTool({
					name: "answer",
					description: "Return an answer",
					parameters: Type.Object({ value: Type.Number() }),
					execute: async (args) => ({ output: [{ type: "text", text: String(args.value) }] }),
				}),
			],
		});
		const open = async () =>
			Runtime.open(
				await openDurableObjectSqliteStorage(this.ctx.storage, { prefix: "agent" }),
				{ models, registry, onReport: ({ error }) => reports.push(String(error)) },
				context,
			);
		let runtime = await open();
		let agent;
		try {
			let conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("answer", { value: 42 }, { id: "a-" + count })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("done")]),
			]);
			const status = (await (await conversation.submit({ type: "input", content: "answer" }, context)).wait(context))
				.status;
			await runtime.close(context);
			runtime = await open();
			conversation = await runtime.root(context);
			const entries = (await conversation.entries({}, 1000, undefined, context)).items;
			agent = {
				status,
				toolResults: entries.filter(ToolResultEntry.is).map((entry) => entry.model[0].content),
				reports,
			};
		} finally {
			await runtime.close(context);
		}
		await db.close();
		const afterClose = await db.all("SELECT * FROM checks ORDER BY id");
		return Response.json({
			images,
			rows,
			binary,
			binaryRead: Array.from(binaryRead.bytes),
			integers,
			precisionErrors,
			defaultStorage: { count: defaultCount, restored: defaultRestored },
			defaultScript,
			afterClose,
			rejected,
			count,
			restored,
			script,
			remoteScript,
			agent,
			changedRows: [inserted, changed],
		});
	}
}
export default { fetch: (request, env) => env.STATE.get(env.STATE.idFromName("check")).fetch(request) };
