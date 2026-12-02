import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { Connection, localDaemon, openProcess } from "../src/index.ts";

test("process pipes preserve Unicode text", async () => {
	const connection = new Connection({ command: [process.env.ARK_ENV_DAEMON ?? localDaemon()] });
	const output: Uint8Array[] = [];
	try {
		const program = await openProcess(connection, {
			cwd: tmpdir(),
			argv: [process.execPath, "-e", "process.stdin.pipe(process.stdout)"],
			onStdout: (bytes) => output.push(bytes),
		});
		program.write("日本🙂");
		program.closeStdin();
		expect(await program.exited).toBe(0);
		expect(Buffer.concat(output).toString("utf8")).toBe("日本🙂");
	} finally {
		connection.close();
	}
});

test("process pipes preserve binary input and separate output streams", async () => {
	const connection = new Connection({ command: [process.env.ARK_ENV_DAEMON ?? localDaemon()] });
	const stdout: Uint8Array[] = [],
		stderr: Uint8Array[] = [];
	try {
		const program = await openProcess(connection, {
			cwd: tmpdir(),
			argv: [
				process.execPath,
				"-e",
				"process.stderr.write('diagnostic'); process.stdin.pipe(process.stdout); process.stdin.on('end',()=>process.exitCode=4)",
			],
			onStdout: (bytes) => stdout.push(bytes),
			onStderr: (bytes) => stderr.push(bytes),
		});
		program.write(new Uint8Array([0, 255, 10, 13, 65]));
		program.closeStdin();
		expect(await program.exited).toBe(4);
		expect([...Buffer.concat(stdout)]).toEqual([0, 255, 10, 13, 65]);
		expect(Buffer.concat(stderr).toString()).toBe("diagnostic");
	} finally {
		connection.close();
	}
});

test("large process writes retain their order across frame boundaries", async () => {
	const connection = new Connection({ command: [process.env.ARK_ENV_DAEMON ?? localDaemon()] });
	const chunks: Uint8Array[] = [],
		input = Buffer.alloc(2500000, 113);
	try {
		const program = await openProcess(connection, {
			cwd: tmpdir(),
			argv: [
				process.execPath,
				"-e",
				"const h=require('node:crypto').createHash('sha256');process.stdin.on('data',b=>h.update(b));process.stdin.on('end',()=>process.stdout.write(h.digest('hex')))",
			],
			onStdout: (bytes) => chunks.push(bytes),
		});
		program.write("first");
		program.write(input);
		program.write("last");
		program.closeStdin();
		expect(await program.exited).toBe(0);
		expect(Buffer.concat(chunks).toString()).toBe(
			createHash("sha256").update("first").update(input).update("last").digest("hex"),
		);
	} finally {
		connection.close();
	}
});

test("process cancellation settles its exit and invalid starts fail before returning a handle", async () => {
	const connection = new Connection({ command: [process.env.ARK_ENV_DAEMON ?? localDaemon()] });
	try {
		await expect(openProcess(connection, { cwd: tmpdir(), argv: [], onStdout() {} })).rejects.toMatchObject({
			code: "EINVAL",
		});
		const program = await openProcess(connection, {
			cwd: tmpdir(),
			argv: [process.execPath, "-e", "setInterval(()=>{},1000)"],
			onStdout() {},
		});
		program.close();
		await expect(program.exited).rejects.toMatchObject({ code: "aborted" });
		program.write("ignored after exit");
		program.closeStdin();
		program.close();
	} finally {
		connection.close();
	}
});

test.each(["stdout", "stderr"] as const)(
	"keeps trailing %s bytes after exit while another process fills the link",
	async (stream) => {
		const connection = new Connection({ command: [process.env.ARK_ENV_DAEMON ?? localDaemon()] });
		const received: Uint8Array[] = [];
		const expected = Buffer.alloc(96 * 1024 + 17, 58);
		let flood: Awaited<ReturnType<typeof openProcess>> | undefined;
		let stalled = false;
		try {
			const program = await openProcess(connection, {
				cwd: tmpdir(),
				argv: [
					process.execPath,
					"-e",
					`process.stdin.once('data', () => { process.stdin.destroy(); setTimeout(() => process.${stream}.end(Buffer.alloc(${expected.length}, 58)), 250); })`,
				],
				onStdout: (bytes) => received.push(bytes),
				onStderr: (bytes) => received.push(bytes),
			});
			flood = await openProcess(connection, {
				cwd: tmpdir(),
				argv: [
					process.execPath,
					"-e",
					"const chunk = Buffer.alloc(1024 * 1024); function write() { process.stdout.write(chunk, write); } write();",
				],
				onStdout: () => {
					if (stalled) return;
					stalled = true;
					program.write("start");
					Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
				},
			});
			expect(await program.exited).toBe(0);
			expect(stalled).toBe(true);
			expect(Buffer.concat(received).equals(expected)).toBe(true);
		} finally {
			flood?.close();
			await flood?.exited.catch(() => {});
			connection.close();
		}
	},
	20_000,
);
