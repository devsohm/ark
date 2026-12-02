import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { Connection, RemoteError, isConnectionLost, type TransportEvents } from "../src/index.ts";

const peer = fileURLToPath(new URL("./fixtures/peer.ts", import.meta.url));

function pipeTransport(opened: TransportEvents[], closes: number[]) {
	return async (token: string, events: TransportEvents) => {
		const child = spawn(process.execPath, [peer, "--token", token], { stdio: ["pipe", "pipe", "pipe"] });
		const index = opened.push(events) - 1;
		closes[index] = 0;
		child.stdout.on("data", (bytes: Buffer) => {
			for (const byte of bytes) events.data(Uint8Array.of(255, byte, 255).subarray(1, 2));
		});
		child.stderr.setEncoding("utf8").on("data", (text: string) => events.log(text));
		child.on("close", () => events.end("transport closed"));
		child.stdin.on("error", () => {});
		return {
			write: (bytes: Uint8Array) => {
				child.stdin.write(bytes);
			},
			close: () => {
				closes[index]!++;
				child.stdin.end();
				child.kill();
			},
		};
	};
}

test("a lazy custom byte stream carries binary replies, events and diagnostic text", async () => {
	const opened: TransportEvents[] = [],
		closes: number[] = [],
		logs: string[] = [];
	const connection = new Connection({ transport: pipeTransport(opened, closes), onLog: (text) => logs.push(text) });
	try {
		expect(opened).toHaveLength(0);
		const payload = Uint8Array.of(0, 255, 1, 128);
		const progress: Uint8Array[] = [];
		const reply = await connection.request(
			"echo",
			{ value: "remote" },
			{
				payload,
				onEvent: (_json, bytes) => progress.push(bytes),
			},
		);
		expect(reply.json.value).toBe("remote");
		expect(reply.payload).toEqual(payload);
		expect(progress).toEqual([payload]);
		await connection.request("log", { message: "adapter diagnostic" });
		await vi.waitFor(() => expect(logs.join("")).toContain("adapter diagnostic"));
		expect(logs).toContain("shell startup");
	} finally {
		connection.close();
	}
	expect(closes).toEqual([1]);
});

test("transport loss ends pending requests and a later request opens a fresh session", async () => {
	const opened: TransportEvents[] = [],
		closes: number[] = [];
	const connection = new Connection({ transport: pipeTransport(opened, closes) });
	try {
		const session = await connection.session();
		let admitted!: () => void;
		const started = new Promise<void>((resolve) => {
			admitted = resolve;
		});
		const waiting = connection.request("hold", {}, { onStart: admitted }).catch((error: unknown) => error);
		await started;
		opened[0]!.end("link disconnected");
		expect(await waiting).toMatchObject({ message: "link disconnected", fields: { lost: true } });
		await expect(connection.request("echo", {}, { session })).rejects.toSatisfy(isConnectionLost);
		expect(await connection.session()).not.toBe(session);
		opened[0]!.end("late old callback");
		expect((await connection.request("echo", { value: 7 })).json.value).toBe(7);
		expect(closes).toEqual([1, 0]);
	} finally {
		connection.close();
	}
	expect(closes).toEqual([1, 1]);
});

test.each([new Error("offline"), "offline"])("failed transport startup can retry: %s", async (failure) => {
	let starts = 0;
	const connection = new Connection({
		transport: async () => {
			starts++;
			throw failure;
		},
	});
	try {
		for (let attempt = 0; attempt < 2; attempt++)
			await expect(connection.info()).rejects.toMatchObject({
				code: "spawn_error",
				message: "offline",
				fields: { lost: true },
			});
		expect(starts).toBe(2);
	} finally {
		connection.close();
	}
});

test.each(["opening", "before hello", "ready"])("a transport's own error survives %s", async (phase) => {
	const refusal = new RemoteError({ code: "EACCES", message: "access refused", marker: 9 });
	const opened: TransportEvents[] = [],
		closes: number[] = [];
	const open = pipeTransport(opened, closes);
	const connection = new Connection({
		transport: async (token, events) => {
			if (phase === "opening") throw refusal;
			if (phase === "before hello") {
				setImmediate(() => events.end(refusal));
				return { write: () => {}, close: () => {} };
			}
			return open(token, events);
		},
	});
	try {
		if (phase === "ready") {
			await connection.info();
			let admitted!: () => void;
			const started = new Promise<void>((resolve) => {
				admitted = resolve;
			});
			const pending = connection.request("hold", {}, { onStart: admitted });
			await started;
			opened[0]!.end(refusal);
			await expect(pending).rejects.toBe(refusal);
		} else await expect(connection.info()).rejects.toMatchObject({ code: "EACCES", fields: { marker: 9 } });
	} finally {
		connection.close();
	}
});

test("an early stream end includes sanitized diagnostics and closes the adapter", async () => {
	let closes = 0;
	const connection = new Connection({
		transport: async (_token, events) => {
			setImmediate(() => {
				events.log("\u001b[31moffline\u001b[0m\n");
				events.end("channel ended");
			});
			return {
				write: () => {},
				close: () => {
					closes++;
				},
			};
		},
	});
	try {
		await expect(connection.info()).rejects.toMatchObject({
			message: "channel ended\nremote stderr:\noffline",
			fields: { lost: true },
		});
		expect(closes).toBe(1);
	} finally {
		connection.close();
	}
});

test("closing while an adapter opens closes its eventual stream", async () => {
	let opened!: () => void,
		finish!: () => void,
		closes = 0;
	const entering = new Promise<void>((resolve) => {
		opened = resolve;
	});
	const gate = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const connection = new Connection({
		transport: async () => {
			opened();
			await gate;
			return {
				write: () => {},
				close: () => {
					closes++;
				},
			};
		},
	});
	const result = connection.info();
	await entering;
	connection.close();
	finish();
	await expect(result).rejects.toMatchObject({ message: "Connection closed" });
	expect(closes).toBe(1);
});

test("cancelling one startup waiter leaves the shared adapter startup running", async () => {
	const opened: TransportEvents[] = [],
		closes: number[] = [];
	let finish!: () => void;
	const gate = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const open = pipeTransport(opened, closes);
	const connection = new Connection({
		transport: async (token, events) => {
			await gate;
			return open(token, events);
		},
	});
	const controller = new AbortController();
	try {
		const cancelled = connection.info(controller.signal),
			shared = connection.info();
		controller.abort();
		await expect(cancelled).rejects.toMatchObject({ code: "aborted" });
		finish();
		expect((await shared).protocol).toBe(1);
		expect(opened).toHaveLength(1);
	} finally {
		finish();
		connection.close();
	}
});

test("malformed adapter bytes during opening refuse startup and permit a later session", async () => {
	const opened: TransportEvents[] = [],
		closes: number[] = [];
	const open = pipeTransport(opened, closes);
	let attempts = 0;
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	const connection = new Connection({
		transport: (token, events) => {
			if (++attempts > 1) return open(token, events);
			return new Promise((resolve) => {
				resolve({ write() {}, close() {} });
				queueMicrotask(() => events.data(Buffer.concat([Buffer.from(`ARK-ENV ${token}\n`), Buffer.alloc(4)])));
			});
		},
	});
	try {
		await expect(connection.info()).rejects.toSatisfy(isConnectionLost);
		expect((await connection.request("echo", { value: "retry" })).json.value).toBe("retry");
		expect(attempts).toBe(2);
	} finally {
		connection.close();
		vi.clearAllTimers();
		vi.useRealTimers();
	}
});
