# Environments

Remote files, processes and terminals for Durable applications.

`openProcess(connection, options)` runs a program directly with separate binary stdin, stdout and stderr. It returns a `RemoteProcess` with a PID, an `exited` promise, `write()`, `closeStdin()` and `close()`. Writes stay ordered, including input larger than a protocol frame. Closing stdin preserves earlier writes. Closing the handle or connection terminates the command and its Unix session or Windows job. When the program exits, its covered descendants also end. Unix jobs in a different process group remain covered if they stay in that session. An older daemon without the `process` feature reports `not_supported`.

Use process pipes for structured protocols such as MCP. Use `openTerminal()` for an interactive terminal and `RemoteExecutionEnv.exec()` for a command with collected output.

Build the client and the daemon for the current machine:

```sh
npm run build --workspace @ark/environments
npm run build:daemon --workspace @ark/environments
```

The daemon needs Rust to build. An installed package uses its native binary without Rust or Node on the remote machine. SSH uses the system's `ssh` program.

Builds publish the completed binary by rename. They do not overwrite an executable that an existing daemon is using.

## Local connection

```ts
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection, localDaemon, RemoteExecutionEnv } from "@ark/environments";
import { BACKGROUND_CONTEXT } from "@ark/core/context";

const cwd = await mkdtemp(join(tmpdir(), "ark-env-example-"));
await writeFile(join(cwd, "sample.txt"), "ready");
const connection = new Connection({ command: [localDaemon()] });
const env = new RemoteExecutionEnv({ connection, id: "local", cwd });
try {
	const result = await env.readTextFile("sample.txt", BACKGROUND_CONTEXT);
	if (!result.ok) throw result.error;
	console.log(result.value);
} finally {
	try {
		await env.cleanup(BACKGROUND_CONTEXT);
	} finally {
		connection.close();
		await rm(cwd, { recursive: true, force: true });
	}
}
```

```text
ready
```

`LocalExecutionEnv` uses Durable's Node environment and adds daemon-backed file listing. `RemoteExecutionEnv` sends filesystem and process operations through the connection. Several environments can share one connection. The caller closes it.

`flushFile()` persists file contents. `flushDir()` persists names created, replaced or removed inside a directory, which JSONL storage needs when `fsync` is enabled. Remote directory flushing requires the daemon's `fsyncdir` feature; a daemon without that feature returns `not_supported`. Both operations honor cancellation and report filesystem errors through the environment result type.

## SSH connections

Set `host`, `knownHostsFile` and `hostKeyAlias`. Optional fields include user, port, identity file and SSH configuration file. Use `scanHostKey()` to inspect the server's keys. Compare fingerprints through a trusted channel before calling `acceptHostKey()`.

`connectSsh()` detects the remote platform and deploys the daemon immediately. `sshConnection()` does this on its first operation. Each restart verifies the daemon's content before running it. Uploads use a temporary file and become active only after their SHA-256 matches. Changed trusted host keys require an explicit `forgetHostKey()` call.

`runDaemon(target, remote, file, args, options)` runs an already deployed executable once over SSH and returns stdout. It does not add `serve` arguments or start a connection. Pass `options.stdin` for input and `options.timeoutMs` to replace the default 60-second deadline. POSIX arguments are shell-quoted; Windows arguments must contain only letters, digits and `._:/=@+-`. Remote errors retain SSH diagnostics in `SshError`.

## Custom byte streams

A `Connection` can use `transport` instead of `command`. The async factory receives a random token and `TransportEvents` callbacks. It returns a `Transport` with `write(bytes)` and `close()`. Return the stream before reporting events. Feed incoming bytes to `events.data()`, diagnostics to `events.log()`, and a stream failure to `events.end(reason)`.

The stream carries the same `ARK-ENV <token>\n` greeting and binary frames as the daemon's standard output. Chunk boundaries have no meaning. The connection handles framing, keepalive, cancellation and session identity. The adapter owns authentication and channel setup. Closing it must end the remote session and its commands. It must stop reporting events after ending the stream.

The factory can reject with a `RemoteError` to preserve a specific refusal code. Other startup failures report `spawn_error` and can be retried by a later operation. Closing the connection while a factory is opening closes its eventual stream. Cancelling one caller's startup wait leaves the shared startup running for other callers.

## Lifetime and cancellation

File and directory readers belong to the daemon session that opened them. A reconnect never reuses an old handle. Close readers when finished. `cleanup()` kills this environment's running commands. It does not close the shared connection.

Watchers restore coverage after a connection loss and report an overflow because changes during the gap are unknown. `openTerminal()` provides raw bytes, input, resize, foreground-job information and an exit promise. PTYs require a Unix remote system.

The protocol carries JSON fields and binary payloads over stdin and stdout. Daemon diagnostics use stderr. Process output supports retained windows, skipped-byte counts and complete-output spill files.

See the [specification](docs/spec.md) for ownership and failure contracts, the [wire protocol](docs/protocol.md) for operations and limits, and the [environment semantics](docs/semantics.md) for files, commands and cancellation.

[API reference](docs/api.md)
