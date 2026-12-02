# Execution environment specification

`@ark/environments` connects a Durable execution environment to a native daemon. The daemon can run locally or through SSH. It does not provide a terminal application or a security sandbox.

## Public interfaces

| Interface            | Responsibility                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `Connection`         | Lazy daemon startup, framed requests, progress, cancellation and session identity              |
| `RemoteExecutionEnv` | Durable file, command and watch operations on the remote machine                               |
| `LocalExecutionEnv`  | Durable Node operations with native daemon file listing                                        |
| `RemoteTerminal`     | Raw terminal bytes, ordered input, resize, foreground job and exit                             |
| `RemoteProcess`      | Separate binary input and output pipes, ordered writes, stdin close and process-group lifetime |
| `RemoteWatcher`      | Watch establishment, loss recovery and gap notification                                        |
| SSH helpers          | Host-key trust, platform detection and verified binary deployment                              |

The [wire protocol](protocol.md) defines operation fields, framing and limits. [Environment semantics](semantics.md) defines file behavior, path rules, execution result precedence and cancellation checkpoints.

## Ownership

The caller owns a connection and closes it explicitly. Several environments may share it. Environment cleanup kills commands belonging to that environment; it does not close the connection.

Readers, writers, watchers and terminals own their request or handle lifetime. File handles belong to the exact daemon session that created them. Requests using a handle from a lost session fail instead of reaching a replacement daemon. Close readers, stop watchers and close terminals when their owner finishes.

Connection close is terminal. Unplanned connection loss rejects pending work, marks the loss and permits a later operation to start a fresh daemon. A lost mutation or command response does not prove that its operation never executed. The library does not automatically replay unknown external effects.

`openProcess()` requires the daemon's `process` feature. It resolves after the `started` event and exposes the request's eventual exit separately. Input writes target the original daemon session. Closing stdin follows queued writes. Later input has no effect: the daemon rejects it with `EBADF`, and the client ignores that write failure. A completed process ends its Unix session or Windows job before reporting its exit. Output bytes from each stream are delivered before the exit result.

After exit, a reader held by link backpressure continues draining its pipe. The idle grace period applies when the pipe is silent, rather than while the link prevents reading. This also applies to command execution and terminal output.

## Failure and cancellation

Environment file methods return Durable `Result` values. Known remote error codes map to stable `FileError` codes; other names map to `unknown`. Existing `FileError` instances retain their identity. Diagnostic messages and native error details may vary by platform.

Directory listings and directory readers omit entries reported as missing during enumeration. Other entry errors fail the operation. This permits concurrent file removal and replacement without discarding the remaining listing.

Cancelling a request or `info(signal)` during startup stops that caller's wait immediately with `aborted`. The shared connection continues starting for other callers. File operations also stop waiting for startup when their context is cancelled.

After a request is sent, cancellation sends a cancel frame and waits up to one second for the daemon's result or error. If the daemon does not answer, the client returns `aborted` and ignores a later reply. A remote command timeout also runs on the client, covering connection startup and an unresponsive daemon. Cancellation of a command or terminal ends its Unix session or Windows job. Explicit kill can stop a command without classifying the request as aborted. Short file operations can finish normally after cancellation is requested. Callers must follow the operation-specific checkpoints in the semantics document.

An output callback failure takes precedence over a command failure. Command timeout, abort, spill failure and process exit follow the documented precedence. Complete output can spill to a file independently of the retained display window.

## Transport and recovery

`ConnectionOptions` selects one startup method: a command or an async transport factory. `Transport` supplies byte writes and close; `TransportEvents` supplies incoming bytes, diagnostics and end notification. Both use the same framing and daemon session protocol. A transport's `RemoteError` keeps its code and fields; a string end reason reports a lost connection. The caller supplies authentication and the channel that carries the bytes.

`runDaemon()` runs a deployed executable once through the same SSH target and optional login shell. It adds only the supplied arguments, sends optional stdin, and returns stdout. The default timeout is 60 seconds. POSIX arguments are quoted independently; Windows rejects arguments outside its plain-word alphabet before launching SSH. Nonzero exit and timeout errors retain SSH diagnostics.

Daemon startup requires a random-token greeting and a protocol handshake. Earlier shell output is diagnostic noise. Framing is length-prefixed, bounded and validated; corrupt frames end the connection. Session payloads are copied before delivery. Progress events do not settle their request.

Connection and daemon pings detect silence. Reconnected watchers establish new coverage and report overflow because changes during the gap are unknown. Watch paths use remote filesystem rules. Listing observes its configured count, byte and time limits and reports truncation explicitly.

SSH host keys are supplied through an explicit known-hosts file and alias. Applications compare newly scanned keys through a trusted channel before accepting them. Deployment verifies the binary content and activates it only after the uploaded checksum agrees. The remote machine needs the native executable; it does not need Node or Rust to run it.

`deployDaemon()` stores executables under `.ark/mobile/tools` in the remote home directory. A name contains `ark-env-` and the first 32 hexadecimal characters of its SHA-256 hash, followed by `.exe` on Windows. Matching files are reused after checksum verification. Uploads use a temporary file before activation. A later connection verifies the executable again and replaces altered content.

## Platform boundaries

SSH uses a 15-second connection timeout and keepalives for an established connection.

The client follows the remote machine's path, file, environment and executable-search rules. Platform and architecture names from Rust are converted by `nodePlatform()` for Node callers. Filesystem edge cases remain subject to native semantics documented in the guide.

Pseudo-terminals require a Unix daemon. Unsupported terminal requests fail on Windows. String command execution and direct argument-array execution remain distinct. Applications supply authentication, authorization, isolation policy, release binaries and any retry policy for operations whose outcome is unknown.

On Linux, Android and macOS, cleanup includes other process groups in the same session, including shell background jobs. A descendant that leaves the session with `setsid` is outside that cleanup. Linux uses a pidfd when available; other supported Unix paths recheck session membership immediately before signalling, leaving a small race window. Process and terminal registrations also carry an identity token, so late cleanup cannot forget or kill a later program that reused the PID. On Windows, a process starts before its job assignment. Children started during that gap can escape the job. Terminating the daemon stops ordinary commands but can leave their descendants running. Process-pipe programs have a separate job for descendants created after assignment.
