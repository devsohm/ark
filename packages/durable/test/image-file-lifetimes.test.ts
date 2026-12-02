import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { detectSupportedImageMimeTypeOf } from "../src/tools/image.ts";

test("image inspection tolerates a file truncated after its header was read", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-image-truncated-"));
	const path = join(directory, "image.png");
	const bytes = new Uint8Array(80);
	bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
	new DataView(bytes.buffer).setUint32(8, 13);
	bytes.set(new TextEncoder().encode("IHDR"), 12);
	await writeFile(path, bytes);
	const file = await open(path, "r+");
	try {
		const initial = await file.stat();
		let reads = 0;
		expect(
			await detectSupportedImageMimeTypeOf({
				size: initial.size,
				async read(offset, length) {
					reads++;
					const block = new Uint8Array(length);
					const result = await file.read(block, 0, length, offset);
					if (offset === 0) await file.truncate(16);
					return block.subarray(0, result.bytesRead);
				},
			}),
		).toBe("image/png");
		expect(reads).toBeGreaterThan(2);
		expect((await file.stat()).size).toBe(16);
	} finally {
		await file.close();
		await rm(directory, { recursive: true, force: true });
	}
});
