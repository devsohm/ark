import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { Connection, isConnectionLost } from "../src/connection/client.ts";

vi.mock("node:child_process", async (original) => {
	const actual = await original<typeof import("node:child_process")>();
	return { ...actual, spawn: vi.fn(actual.spawn) };
});

afterEach(() => vi.restoreAllMocks());

test.each([new Error("Pipe write failed"), "Pipe write failed"])(
	"startup propagates a writable-pipe failure, closes its child and permits a fresh connection: %s",
	async (failure) => {
		const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
		let stopped: Promise<void> | undefined;
		let stop: (() => void) | undefined;
		vi.mocked(spawn).mockImplementationOnce((command, args, options) => {
			const child = actual.spawn(command, args ?? [], options);
			if (!child.stdin) throw new Error("Expected a writable daemon pipe");
			stopped = new Promise<void>((resolve) => child.once("close", () => resolve()));
			stop = () => {
				child.kill();
			};
			vi.spyOn(child.stdin, "write").mockImplementationOnce(() => {
				throw failure;
			});
			return child;
		});
		const connection = new Connection({
			command: [process.execPath, fileURLToPath(new URL("./fixtures/peer.ts", import.meta.url))],
		});
		try {
			if (failure instanceof Error) await expect(connection.info()).rejects.toBe(failure);
			else await expect(connection.info()).rejects.toSatisfy(isConnectionLost);
			if (!stopped) throw new Error("The daemon did not start");
			await stopped;
			expect((await connection.request("echo", { value: "reconnected" })).json).toEqual({ value: "reconnected" });
		} finally {
			connection.close();
			stop?.();
			await stopped;
		}
	},
);

test("a child-process error after hello rejects pending work and allows a fresh daemon", async () => {
	const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
	let child: ChildProcess | undefined;
	let stopped: Promise<void> | undefined;
	vi.mocked(spawn).mockImplementationOnce((command, args, options) => {
		child = actual.spawn(command, args ?? [], options);
		stopped = new Promise<void>((resolve) => child!.once("close", () => resolve()));
		return child;
	});
	const connection = new Connection({
		command: [process.execPath, fileURLToPath(new URL("./fixtures/peer.ts", import.meta.url))],
	});
	try {
		await connection.info();
		let admit!: () => void;
		const started = new Promise<void>((resolve) => {
			admit = resolve;
		});
		const waiting = connection.request("hold", {}, { onStart: admit });
		await started;
		child!.emit("error", new Error("Process channel failed"));
		await expect(waiting).rejects.toSatisfy(isConnectionLost);
		await stopped;
		expect((await connection.request("echo", { value: "restored" })).json.value).toBe("restored");
	} finally {
		connection.close();
		child?.kill();
		await stopped;
	}
});
