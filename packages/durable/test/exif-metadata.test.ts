import { expect, test } from "vitest";
import { exifOrientation } from "../src/images/exif.ts";

function tiff(orientation: number, little: boolean): Buffer {
	const bytes = Buffer.alloc(26);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	bytes.write(little ? "II" : "MM");
	view.setUint16(2, 42, little);
	view.setUint32(4, 8, little);
	view.setUint16(8, 1, little);
	view.setUint16(10, 0x112, little);
	view.setUint16(12, 3, little);
	view.setUint32(14, 1, little);
	view.setUint16(18, orientation, little);
	return bytes;
}
function jpeg(metadata: Uint8Array, padding = false): Buffer {
	const body = Buffer.concat([Buffer.from("Exif\0\0"), metadata]);
	const header = Buffer.alloc(4);
	header.set([255, 225]);
	header.writeUInt16BE(body.length + 2, 2);
	return Buffer.concat([
		Buffer.from([255, 216, 255, 224, 0, 7]),
		Buffer.from("JFIF\0"),
		padding ? Buffer.from([255, 255]) : Buffer.alloc(0),
		header,
		body,
	]);
}
function webp(metadata: Uint8Array, prefix = false): Buffer {
	function chunk(name: string, body: Uint8Array) {
		const header = Buffer.alloc(8);
		header.write(name);
		header.writeUInt32LE(body.length, 4);
		return Buffer.concat([header, body, Buffer.alloc(body.length % 2)]);
	}
	const body = Buffer.concat([
		Buffer.from("WEBP"),
		chunk("JUNK", Buffer.from([1, 2, 3])),
		chunk("EXIF", Buffer.concat([prefix ? Buffer.from("Exif\0\0") : Buffer.alloc(0), metadata])),
	]);
	const header = Buffer.alloc(8);
	header.write("RIFF");
	header.writeUInt32LE(body.length, 4);
	return Buffer.concat([header, body]);
}

test.each([false, true])("JPEG and WebP metadata preserve all eight orientations, little endian=%s", (little) => {
	for (let orientation = 1; orientation <= 8; orientation++)
		for (const bytes of [
			jpeg(tiff(orientation, little)),
			jpeg(tiff(orientation, little), true),
			webp(tiff(orientation, little)),
			webp(tiff(orientation, little), true),
		]) {
			const backing = Buffer.concat([Buffer.from("unrelated prefix"), bytes, Buffer.from("trailing bytes")]);
			expect(exifOrientation(backing.subarray(16, 16 + bytes.length))).toBe(orientation);
		}
});

test("missing metadata and malformed container markers retain the unrotated orientation", () => {
	for (const bytes of [
		Buffer.alloc(0),
		Buffer.from("RIFF0000WAVE"),
		Buffer.from("RIFF0000WEBP"),
		Buffer.from([255, 216, 0, 0, 0, 0]),
		Buffer.from([255, 216, 255, 224, 0, 50]),
		Buffer.from([255, 216, 255, 225, 0, 8, 78, 111, 116, 69, 120, 105, 102]),
	])
		expect(exifOrientation(bytes)).toBe(1);
});

test.each([false, true])(
	"truncated directories, unrelated tags and invalid orientations are ignored, little endian=%s",
	(little) => {
		const missingDirectory = tiff(6, little);
		new DataView(missingDirectory.buffer, missingDirectory.byteOffset, missingDirectory.byteLength).setUint32(
			4,
			1000,
			little,
		);
		const unrelated = tiff(6, little);
		new DataView(unrelated.buffer, unrelated.byteOffset, unrelated.byteLength).setUint16(10, 0x113, little);
		for (const metadata of [
			tiff(6, little).subarray(0, 6),
			missingDirectory,
			tiff(6, little).subarray(0, 16),
			unrelated,
			tiff(0, little),
			tiff(9, little),
		])
			for (const bytes of [jpeg(metadata), webp(metadata)]) expect(exifOrientation(bytes)).toBe(1);
	},
);
