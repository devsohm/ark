import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { MessageChannel, Worker } from "node:worker_threads";
import { PhotonImage } from "@silvia-odwyer/photon/photon_rs.js";
import { expect, test } from "vitest";
import { createNodePhotonImages } from "../src/images/node.ts";
import type { PrepareReply, PrepareRequest } from "../src/images/node-worker.ts";

test("the native image worker keeps concurrent replies separate and exits after its ports close", async () => {
	await createNodePhotonImages({ worker: false });
	const image = new PhotonImage(new Uint8Array(24 * 16 * 4).fill(255), 24, 16);
	const channel = new MessageChannel();
	const script = `
import { parentPort, workerData } from 'node:worker_threads';
await import(workerData.module);
workerData.control.on('message', () => {
  parentPort.close();
  workerData.control.close();
});
parentPort.postMessage({ ready: true });
`;
	const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(script)}`), {
		workerData: { module: new URL("../src/images/node-worker.ts", import.meta.url).href, control: channel.port1 },
		transferList: [channel.port1],
	});
	const done = Promise.withResolvers<void>();
	const replies = new Map<number, PrepareReply>();
	const failed = (error: Error) => done.reject(error);
	try {
		expect(await once(worker, "message", { signal: AbortSignal.timeout(3000) })).toEqual([{ ready: true }]);
		worker.on("error", failed);
		worker.on("message", (reply: PrepareReply) => {
			replies.set(reply.id, reply);
			if (replies.size === 3) done.resolve();
		});
		const bytes = image.get_bytes();
		for (const [id, width] of [
			[11, 24],
			[4, 6],
			[27, 3],
		] as const)
			worker.postMessage({
				id,
				bytes,
				mimeType: "image/png",
				limits: { maxWidth: width, maxHeight: 100, maxBytes: 100_000 },
			} satisfies PrepareRequest);
		await Promise.race([
			done.promise,
			new Promise<never>((_, reject) => {
				AbortSignal.timeout(3000).addEventListener("abort", () => reject(new Error("Image replies timed out")), {
					once: true,
				});
			}),
		]);
		for (const [id, width, height] of [
			[11, 24, 16],
			[4, 6, 4],
			[27, 3, 2],
		] as const) {
			const reply = replies.get(id);
			if (!reply || "error" in reply || !reply.result) throw new Error(`Image request ${id} failed`);
			expect(reply.result.mimeType).toBe("image/png");
			const decoded = PhotonImage.new_from_byteslice(Buffer.from(reply.result.data, "base64"));
			try {
				expect([decoded.get_width(), decoded.get_height()]).toEqual([width, height]);
				expect([...decoded.get_raw_pixels()].every((value) => value === 255)).toBe(true);
			} finally {
				decoded.free();
			}
		}
		const exited = once(worker, "exit", { signal: AbortSignal.timeout(3000) });
		channel.port2.postMessage("stop");
		expect(await exited).toEqual([0]);
	} finally {
		worker.off("error", failed);
		channel.port2.close();
		await worker.terminate();
		image.free();
	}
});

test("starting the image worker without a parent thread fails with its startup error", () => {
	const file = new URL("../src/images/node-worker.ts", import.meta.url).href;
	const result = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(file)});`], {
		encoding: "utf8",
		timeout: 5000,
	});
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("The Photon image worker needs a parent thread");
});
