import { afterEach, expect, test, vi } from "vitest";
import {
	closeOpenAICodexWebSocketSessions,
	getOpenAICodexWebSocketDebugStats,
	resetOpenAICodexWebSocketDebugStats,
	runCodexWebSocket,
} from "../src/api/openai/codex-websocket.ts";

type Listener = (event: unknown) => void;
class Socket {
	readyState = 0;
	readonly listeners = new Map<string, Set<Listener>>();
	readonly closed: { code?: number; reason?: string }[] = [];
	readonly sent: string[] = [];
	readonly sendFrames: (socket: Socket) => void;
	constructor(sendFrames: (socket: Socket) => void = () => {}) {
		this.sendFrames = sendFrames;
	}
	addEventListener(type: string, listener: Listener) {
		let group = this.listeners.get(type);
		if (!group) this.listeners.set(type, (group = new Set()));
		group.add(listener);
	}
	removeEventListener(type: string, listener: Listener) {
		this.listeners.get(type)?.delete(listener);
	}
	emit(type: string, event: unknown) {
		for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
	}
	send(value: string) {
		this.sent.push(value);
		queueMicrotask(() => this.sendFrames(this));
	}
	close(code?: number, reason?: string) {
		this.readyState = 3;
		this.closed.push({ code, reason });
	}
	get listenerCount() {
		return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0);
	}
}
function sockets(connect: (socket: Socket) => void, send?: (socket: Socket) => void) {
	const created: Socket[] = [];
	vi.stubGlobal(
		"WebSocket",
		class extends Socket {
			constructor() {
				super(send);
				created.push(this);
				queueMicrotask(() => connect(this));
			}
		},
	);
	return created;
}
const opened = (socket: Socket) => {
	socket.readyState = 1;
	socket.emit("open", {});
};
const complete = (socket: Socket) => socket.emit("message", { data: '{"type":"response.completed"}' });
function run(options: Partial<Parameters<typeof runCodexWebSocket>[0]> = {}) {
	return runCodexWebSocket({
		url: "wss://provider.invalid/responses",
		headers: new Headers(),
		body: { model: "test" },
		session: undefined,
		account: "account",
		signal: undefined,
		connectTimeout: 1000,
		idleTimeout: 1000,
		cached: false,
		async consume(events) {
			for await (const _event of events) {
			}
			return { responseId: "response", items: [] };
		},
		...options,
	});
}
afterEach(() => {
	closeOpenAICodexWebSocketSessions();
	resetOpenAICodexWebSocketDebugStats();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

test.each([
	[undefined, "WebSocket error"],
	[null, "WebSocket error"],
	[42, "WebSocket error"],
	[{}, "WebSocket error"],
	[{ message: "connection refused" }, "connection refused"],
	[{ error: new Error("nested failure") }, "nested failure"],
	[{ error: { message: "nested message" } }, "nested message"],
	[{ error: { message: "" } }, "WebSocket error"],
] satisfies [unknown, string][])("connection errors retain their useful diagnostic for %j", async (event, message) => {
	const created = sockets((socket) => socket.emit("error", event));
	await expect(run()).rejects.toThrow(message);
	expect(created[0]?.listenerCount).toBe(0);
});

test.each([
	[undefined, "WebSocket closed"],
	[{}, "WebSocket closed"],
	[{ code: 1009 }, "WebSocket closed 1009 message too big"],
	[{ code: 1000, reason: "peer shutdown", wasClean: true }, "WebSocket closed 1000 peer shutdown"],
] satisfies [unknown, string][])("connection closure reports its code and reason for %j", async (event, message) => {
	const created = sockets((socket) => socket.emit("close", event));
	await expect(run()).rejects.toThrow(message);
	expect(created[0]?.listenerCount).toBe(0);
});

test("a connection deadline closes the unfinished socket and detaches its listeners", async () => {
	const created = sockets(() => {});
	await expect(run({ connectTimeout: 5 })).rejects.toThrow("WebSocket connect timeout after 5ms");
	expect(created[0]?.closed).toEqual([{ code: 1000, reason: "connect_timeout" }]);
	expect(created[0]?.listenerCount).toBe(0);
});

test("cancelling a pending connection closes its socket and removes the abort listener", async () => {
	const controller = new AbortController();
	const created = sockets(() => controller.abort());
	await expect(run({ signal: controller.signal })).rejects.toThrow("Request was aborted");
	expect(created[0]?.closed).toEqual([{ code: 1000, reason: "aborted" }]);
	expect(created[0]?.listenerCount).toBe(0);
});

test.each(["opened", "cancelled"] as const)(
	"callbacks already queued by the transport cannot resettle an %s connection",
	async (outcome) => {
		const controller = new AbortController();
		const created = sockets((socket) => {
			const queued = ["open", "error", "close"].flatMap((type) => [...(socket.listeners.get(type) ?? [])]);
			if (outcome === "opened") opened(socket);
			else controller.abort();
			for (const listener of queued) listener({ message: "Late transport error", code: 1006 });
		}, complete);
		const pending = run({ signal: controller.signal });
		if (outcome === "cancelled") await expect(pending).rejects.toThrow("Request was aborted");
		else await pending;
		expect(created[0]?.closed).toEqual([{ code: 1000, reason: outcome === "opened" ? "done" : "aborted" }]);
		expect(created[0]?.sent).toHaveLength(outcome === "opened" ? 1 : 0);
		expect(created[0]?.listenerCount).toBe(0);
	},
);

test("an already queued idle timeout cannot close a cached socket that another request has acquired", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const scheduled = vi.spyOn(globalThis, "setTimeout"),
		created = sockets(opened, complete),
		entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	try {
		await run({ session: "idle-reacquired", cached: true });
		const idle = scheduled.mock.calls.find(([, delay]) => delay === 5 * 60_000)?.[0];
		if (typeof idle !== "function") throw new Error("Expected an idle connection timeout");
		const pending = run({
			session: "idle-reacquired",
			cached: true,
			async consume(events) {
				for await (const _event of events) {
					entered.resolve();
					await release.promise;
				}
				return { responseId: "reacquired-response", items: [] };
			},
		});
		await entered.promise;
		idle();
		expect(created[0]?.closed).toEqual([]);
		release.resolve();
		await pending;
		expect(created).toHaveLength(1);
		expect(created[0]?.sent).toHaveLength(2);
		expect(created[0]?.closed).toEqual([]);
	} finally {
		release.resolve();
		scheduled.mockRestore();
	}
});

test("a connection cancelled before setup sends nothing and does not poison a later session request", async () => {
	const controller = new AbortController();
	controller.abort();
	const created = sockets(opened, complete);
	await expect(run({ session: "pre-cancelled", cached: true, signal: controller.signal })).rejects.toThrow(
		"Request was aborted",
	);
	expect(created[0]?.sent).toEqual([]);
	expect(created[0]?.closed).toEqual([{ code: 1000, reason: "aborted" }]);
	expect(created[0]?.listenerCount).toBe(0);
	expect(getOpenAICodexWebSocketDebugStats("pre-cancelled")).toBeUndefined();
	await run({ session: "pre-cancelled", cached: true });
	expect(created).toHaveLength(2);
	expect(created[1]?.sent).toEqual(['{"type":"response.create","model":"test"}']);
	expect(created[1]?.closed).toEqual([]);
	expect(getOpenAICodexWebSocketDebugStats("pre-cancelled")).toMatchObject({
		requests: 1,
		connectionsCreated: 1,
		connectionsReused: 0,
	});
});

test("zero deadlines disable timers while a pending connection remains cancellable", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const controller = new AbortController();
	const created = sockets(() => {});
	const pending = expect(run({ signal: controller.signal, connectTimeout: 0, idleTimeout: 0 })).rejects.toThrow(
		"Request was aborted",
	);
	expect(vi.getTimerCount()).toBe(0);
	controller.abort();
	await pending;
	expect(created[0]?.closed).toEqual([{ code: 1000, reason: "aborted" }]);
	expect(created[0]?.listenerCount).toBe(0);
});

test("closing an unknown session leaves another session's cached socket reusable", async () => {
	const created = sockets(opened, complete);
	await run({ session: "retained-session", cached: true });
	closeOpenAICodexWebSocketSessions("absent-session");
	await run({ session: "retained-session", cached: true });
	expect(created).toHaveLength(1);
	expect(created[0]?.closed).toEqual([]);
	expect(getOpenAICodexWebSocketDebugStats("retained-session")).toMatchObject({
		requests: 2,
		connectionsCreated: 1,
		connectionsReused: 1,
	});
});

test("cancellation after consuming a response retires the cached connection", async () => {
	const controller = new AbortController();
	const created = sockets(opened, complete);
	await run({
		session: "cancelled-consumer",
		cached: true,
		signal: controller.signal,
		async consume(events) {
			for await (const _event of events) {
			}
			controller.abort();
			return { responseId: "cancelled-response", items: [] };
		},
	});
	expect(created[0]?.closed).toEqual([{ code: 1000, reason: "done" }]);
	expect(created[0]?.listenerCount).toBe(0);
	await run({ session: "cancelled-consumer", cached: true });
	expect(created).toHaveLength(2);
	expect(getOpenAICodexWebSocketDebugStats("cancelled-consumer")).toMatchObject({
		requests: 2,
		connectionsCreated: 2,
		connectionsReused: 0,
	});
});

test("cached requests without input continue from an empty response context", async () => {
	const created = sockets(opened, complete);
	await run({ session: "empty-context", cached: true });
	await run({ session: "empty-context", cached: true });
	expect(created).toHaveLength(1);
	expect(created[0]?.sent.map((message) => JSON.parse(message))).toEqual([
		{ type: "response.create", model: "test" },
		{ type: "response.create", model: "test", previous_response_id: "response", input: [] },
	]);
	expect(getOpenAICodexWebSocketDebugStats("empty-context")).toMatchObject({
		deltaRequests: 1,
		lastInputItems: 0,
		lastDeltaInputItems: 0,
		lastPreviousResponseId: "response",
	});
});

test.each([
	[undefined, "WebSocket transport is not available"],
	[
		function InvalidSocket() {
			return {};
		},
		"WebSocket constructor returned an invalid socket",
	],
	[
		function FailedSocket() {
			throw "constructor rejected";
		},
		"constructor rejected",
	],
] satisfies [unknown, string][])(
	"unavailable or invalid socket constructors fail cleanly: %s",
	async (constructor, message) => {
		vi.stubGlobal("WebSocket", constructor);
		await expect(run()).rejects.toThrow(message);
	},
);

test.each(["array-buffer", "typed-array", "blob"] as const)(
	"%s frames decode into response events and clean up after completion",
	async (format) => {
		const bytes = new TextEncoder().encode('{"type":"response.completed"}');
		const data = format === "array-buffer" ? bytes.buffer : format === "typed-array" ? bytes : new Blob([bytes]);
		const received: unknown[] = [];
		const created = sockets(opened, (socket) => {
			socket.emit("message", undefined);
			socket.emit("message", { data: null });
			socket.emit("message", { data: { arrayBuffer: async () => "not bytes" } });
			socket.emit("message", { data });
		});
		await run({
			async consume(events) {
				for await (const event of events) received.push(event);
				return { items: [] };
			},
		});
		expect(received).toEqual([{ type: "response.completed" }]);
		expect(created[0]?.closed).toEqual([{ code: 1000, reason: "done" }]);
		expect(created[0]?.listenerCount).toBe(0);
	},
);

test("failed binary-frame decoding rejects the run with a protocol error", async () => {
	const created = sockets(opened, (socket) =>
		socket.emit("message", {
			data: {
				arrayBuffer: async () => {
					throw new Error("binary frame lost");
				},
			},
		}),
	);
	await expect(run()).rejects.toMatchObject({
		name: "CodexProtocolError",
		message: expect.stringContaining("binary frame lost"),
	});
	expect(created[0]?.listenerCount).toBe(0);
	expect(created[0]?.closed).toHaveLength(1);
});

test("idle cached sockets expire and debug snapshots cannot mutate the stored counters", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const created = sockets(opened, complete);
	await run({ session: "idle-session", cached: true });
	const stats = getOpenAICodexWebSocketDebugStats("idle-session");
	if (!stats) throw new Error("Missing session debug counters");
	stats.requests = 100;
	expect(getOpenAICodexWebSocketDebugStats("idle-session")?.requests).toBe(1);
	await vi.advanceTimersByTimeAsync(5 * 60_000);
	expect(created[0]?.closed).toEqual([{ code: 1000, reason: "idle_timeout" }]);
	await run({ session: "idle-session", cached: true });
	expect(created).toHaveLength(2);
	expect(getOpenAICodexWebSocketDebugStats("idle-session")).toMatchObject({
		requests: 2,
		connectionsCreated: 2,
		connectionsReused: 0,
	});
	closeOpenAICodexWebSocketSessions("idle-session");
	expect(created[1]?.closed).toEqual([{ code: 1000, reason: "debug_close" }]);
	resetOpenAICodexWebSocketDebugStats("idle-session");
	expect(getOpenAICodexWebSocketDebugStats("idle-session")).toBeUndefined();
});
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";

test("a malformed live WebSocket frame ends the request and a later request opens a fresh socket", async () => {
	const server = createServer(),
		connections = new Set<Duplex>();
	let upgrades = 0;
	server.on("connection", (socket) => {
		connections.add(socket);
		socket.once("close", () => connections.delete(socket));
	});
	server.on("upgrade", (request, socket) => {
		const key = request.headers["sec-websocket-key"];
		if (typeof key !== "string") {
			socket.destroy();
			return;
		}
		const invalid = ++upgrades === 1;
		const accept = createHash("sha1")
			.update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
			.digest("base64");
		socket.write(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		socket.once("data", () => {
			if (invalid) socket.write(Buffer.from([0x81, 1, 0xff]));
			else {
				const body = Buffer.from('{"type":"response.completed"}');
				socket.write(Buffer.concat([Buffer.from([0x81, body.length]), body]));
			}
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("The WebSocket fixture did not bind to TCP");
	const options = { url: `ws://127.0.0.1:${address.port}/responses`, session: "malformed-native-frame", cached: true };
	try {
		await expect(run(options)).rejects.toThrow();
		await run(options);
		expect(upgrades).toBe(2);
		expect(getOpenAICodexWebSocketDebugStats(options.session)).toMatchObject({
			requests: 2,
			connectionsCreated: 2,
			connectionsReused: 0,
		});
	} finally {
		closeOpenAICodexWebSocketSessions(options.session);
		for (const socket of connections) socket.destroy();
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
	}
});
