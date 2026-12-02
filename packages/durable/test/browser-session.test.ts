import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { bundleCoverage } from "../../../scripts/coverage-instrument.ts";

const chromium = [process.env.CHROMIUM_BIN, "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(
	(path): path is string => path !== undefined && existsSync(path),
);

function assertRecord(value: unknown): asserts value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error("The browser returned a non-object protocol message");
}

test.skipIf(chromium === undefined)(
	"a real browser persists a deferred document at its deadline and restores it from IndexedDB",
	async () => {
		if (!chromium) throw new Error("Chromium is unavailable");
		const directory = await mkdtemp(join(tmpdir(), "ark-browser-session-"));
		const coverage = bundleCoverage(process.env.ARK_COVERAGE_DIRECTORY);
		let child: ReturnType<typeof spawn> | undefined;
		let socket: WebSocket | undefined;
		try {
			await build({
				entryPoints: [fileURLToPath(new URL("./fixtures/browser-session.ts", import.meta.url))],
				outfile: join(directory, "run.js"),
				bundle: true,
				platform: "browser",
				conditions: ["source"],
				plugins: [coverage.plugin],
			});
			const page = join(directory, "index.html");
			await writeFile(page, '<pre id="result">pending</pre><script src="run.js"></script>');
			child = spawn(
				chromium,
				[
					"--headless",
					"--no-sandbox",
					"--no-zygote",
					"--disable-gpu",
					"--disable-dev-shm-usage",
					"--disable-background-networking",
					"--no-first-run",
					"--password-store=basic",
					"--use-mock-keychain",
					`--user-data-dir=${join(directory, "profile")}`,
					"--remote-debugging-port=0",
					"about:blank",
				],
				{ stdio: ["ignore", "ignore", "pipe"] },
			);
			let diagnostics = "";
			child.on("error", (error) => {
				diagnostics = error.message;
			});
			child.stderr?.on("data", (chunk) => {
				diagnostics += String(chunk);
			});
			let address: string | undefined;
			for (let attempt = 0; attempt < 200; attempt++) {
				const portFile = join(directory, "profile", "DevToolsActivePort");
				if (existsSync(portFile)) {
					const [port, path] = (await readFile(portFile, "utf8")).trim().split("\n");
					if (port && path) {
						address = `ws://127.0.0.1:${port}${path}`;
						break;
					}
				}
				if (child.exitCode !== null) throw new Error(`Chromium exited: ${diagnostics}`);
				await delay(25);
			}
			if (!address) throw new Error(`Chromium did not start: ${diagnostics}`);
			const connection = new WebSocket(address);
			socket = connection;
			await once(connection, "open", { signal: AbortSignal.timeout(5000) });
			let sequence = 0;
			const pending = new Map<number, PromiseWithResolvers<Record<string, unknown>>>();
			connection.addEventListener("close", () => {
				for (const response of pending.values()) response.reject(new Error("The browser disconnected"));
				pending.clear();
			});
			connection.addEventListener("message", ({ data }) => {
				const message: unknown = JSON.parse(String(data));
				assertRecord(message);
				if (typeof message.id !== "number") return;
				const response = pending.get(message.id);
				if (!response) return;
				pending.delete(message.id);
				if (message.error) response.reject(new Error(JSON.stringify(message.error)));
				else {
					const result = message.result;
					assertRecord(result);
					response.resolve(result);
				}
			});
			const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
				const response = Promise.withResolvers<Record<string, unknown>>();
				const id = ++sequence;
				pending.set(id, response);
				connection.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
				const timeout = setTimeout(() => {
					pending.delete(id);
					response.reject(new Error(`The browser did not answer ${method}`));
				}, 15_000);
				return response.promise.finally(() => clearTimeout(timeout));
			};
			const { targetId } = await send("Target.createTarget", { url: "about:blank" });
			if (typeof targetId !== "string") throw new Error("Chromium did not create a page");
			const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
			if (typeof sessionId !== "string") throw new Error("Chromium did not attach its page");
			await send("Page.enable", {}, sessionId);
			await send("Page.navigate", { url: pathToFileURL(page).href }, sessionId);
			const evaluated = await send(
				"Runtime.evaluate",
				{
					expression: `new Promise((resolve, reject) => {
const deadline = Date.now() + 10000;
function poll() {
  const value = document.getElementById("result")?.textContent;
  if (value && value !== "pending") resolve(value);
  else if (Date.now() > deadline) reject(new Error("The session scenario did not finish"));
  else setTimeout(poll, 20);
}
poll();
})`,
					awaitPromise: true,
					returnByValue: true,
				},
				sessionId,
			);
			if (evaluated.exceptionDetails) throw new Error(JSON.stringify(evaluated.exceptionDetails));
			const returned = evaluated.result;
			assertRecord(returned);
			const encoded = returned.value;
			if (typeof encoded !== "string") throw new Error("The browser session did not return its result");
			const result = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
			if (result.coverage) coverage.write(result.coverage);
			expect(result.value, result.error).toEqual({
				beforeDeadline: 0,
				storedCommits: 1,
				preview: { count: 7 },
				durable: { count: 7 },
				restored: { count: 7 },
				closed: { kind: "closed" },
			});
		} finally {
			socket?.close();
			if (child?.pid !== undefined && child.exitCode === null) {
				const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) });
				child.kill("SIGTERM");
				await exited;
			}
			await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
		}
	},
	40_000,
);
