import { once } from "node:events";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MessageChannel, Worker } from "node:worker_threads";
import { PhotonImage } from "@silvia-odwyer/photon/photon_rs.js";
import { expect, test } from "vitest";
import { createNodePhotonImages } from "../src/images/node.ts";
import type { PrepareRequest } from "../src/images/node-worker.ts";

test.each(["error", "text"])(
	"the image worker replies and stays usable after a native cleanup failure: %s",
	async (kind) => {
		await createNodePhotonImages({ worker: false });
		const image = new PhotonImage(new Uint8Array(16).fill(255), 2, 2);
		let bytes: Uint8Array;
		try {
			bytes = image.get_bytes();
		} finally {
			image.free();
		}
		const entry = realpathSync(fileURLToPath(new URL("../src/images/node-worker.ts", import.meta.url)));
		// Inject the native dependency's failure in an isolated thread, after it releases the real image.
		const setup = `
import { parentPort, workerData } from "node:worker_threads";
import { pathToFileURL } from "node:url";
const { PhotonImage } = await import(workerData.native);
const release = PhotonImage.prototype.free;
PhotonImage.prototype.free = function () {
  release.call(this);
  throw workerData.kind === "error" ? new Error("Native cleanup failed") : "Native cleanup failed";
};
await import(pathToFileURL(workerData.entry).href);
workerData.control.on("message", () => {
  parentPort.close();
  workerData.control.close();
});
parentPort.postMessage({ ready: true, entry: workerData.entry });
`;
		const control = new MessageChannel();
		const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(setup)}`), {
			workerData: {
				entry,
				native: import.meta.resolve("@silvia-odwyer/photon/photon_rs.js"),
				kind,
				control: control.port1,
			},
			transferList: [control.port1],
		});
		const limits = { maxWidth: 4, maxHeight: 4, maxBytes: 10_000 };
		try {
			expect(await once(worker, "message", { signal: AbortSignal.timeout(3000) })).toEqual([{ ready: true, entry }]);
			for (const [id, input] of [
				[17, bytes],
				[8, new Uint8Array()],
				[29, bytes],
			] satisfies [number, Uint8Array][]) {
				const reply = once(worker, "message", { signal: AbortSignal.timeout(3000) });
				worker.postMessage({ id, bytes: input, mimeType: "image/png", limits } satisfies PrepareRequest);
				expect(await reply).toEqual([
					input.length
						? { kind: "failed", id, error: "Native cleanup failed" }
						: { kind: "prepared", id, result: undefined },
				]);
			}
			const exited = once(worker, "exit", { signal: AbortSignal.timeout(3000) });
			control.port2.postMessage("stop");
			expect(await exited).toEqual([0]);
		} finally {
			control.port2.close();
			await worker.terminate();
		}
	},
);
