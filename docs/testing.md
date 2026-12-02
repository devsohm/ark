# Test the toolkit

Ark's tests use owned source, local fixtures and disposable processes. They run
without model-provider credentials. The [behavior map](test-coverage.json) links
package behavior to its tests. A passing test establishes its assertions, not
all possible behavior.

## Run the complete local check

Use Node.js 22.19 or later, npm and Rust. The release checks use Node.js 26.10
and Rust 1.98.1. Install workspace and local Workers test dependencies:

```sh
npm ci
npm ci --prefix test/workers --ignore-scripts
VITEST_MAX_WORKERS=2 npm run verify
```

`verify` checks formatting, builds, types, package boundaries, tooling, source
coverage, the Rust daemon, local Workers execution and installed archives. It
stops on a failed stage. Read the exit status and skip counts before accepting
a run. The command does not contact model providers or deploy an application.

Vitest builds the local environment daemon before source tests, including
filtered runs. Set `VITEST_MAX_WORKERS=2` to limit parallel workers. If the
operating system's temporary directory is full or has reached a user quota,
set `TMPDIR` to a writable directory with a short path. Native Unix socket paths
have a length limit.

## SQLite statement compilation counters

Node.js 26.13.1 embeds SQLite 3.54.1. In that combination, clearing statement
bindings can force SQLite to compile a cached statement again on each execution.
A higher compilation count does not by itself mean that Ark prepared a new
statement or changed its commit guarantees. The release runtime, Node.js 26.10.0
with SQLite 3.53.4, does not reproduce this counter regression. See the
[SQLite report and fix](https://sqlite.org/forum/forumpost/b4f0958dac).

When investigating query compilation, record `process.version` and
`process.versions.sqlite` and reproduce the query with `node:sqlite` directly
before changing the storage adapter.

## Run one package or check

Run these commands from the workspace root:

```sh
npm test -- packages/durable/test
npm test -- packages/core/test
npm run test:tooling
npm run test:coverage
npm run test:coverage:full
npm run coverage:gaps -- packages/durable/src 50
npm run test:workers
cargo test --locked --manifest-path packages/environments/daemon/Cargo.toml
```

`npm run check` checks TypeScript and the package layout. The package check verifies the current workspace dependency boundaries and
matching workspace versions. It also rejects undeclared package directories
and source dependencies.

Builds remove generated `dist` directories before compiling. Installed-package
verification uses fresh archives and normal Node package resolution in a
temporary consumer. It checks exports, compiled declarations, package contents,
native tools, Code Mode, images and SQLite persistence, then removes the consumer.

## Read the package checks

| Package      | Main behavior under test                                                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core         | Cancellation, JSON edits and replay, dense-array rules, watches, bounded output, schema validation, Store transactions, claims, queries and archives |
| AI           | Provider request encoding, streaming responses, tool arguments, retries, typed catalogs, authentication and transport boundaries                     |
| Durable      | Atomic publication, grouped commits, documents, tasks, tools, extensions, hooks, compaction, cancellation, recovery and storage conformance          |
| Code Mode    | QuickJS execution, tool calls, limits, cancellation, deterministic delivery, source declarations and portable executors                              |
| Environments | Files, processes, terminals, watches, connection loss, SSH configuration, transfers and daemon deployment                                            |
| Telemetry    | Span lifetimes, typed schemas, metrics, propagation, in-memory recording and adapter conformance                                                     |

The registry-reader tests use the structural observation contract directly.
They do not need a remote-object runtime. Store tests open Core's Store and
Durable's `StoreStorage` directly. They cover independent owner namespaces,
reopening, document history, archive restoration and outbox replay.

Recovery tests kill actual child processes and reopen their storage. Saved task
phases can resume after setup and `resume()`. These checks do not establish
exactly-once remote effects. Tools still need explicit replay policies and
external services still need suitable idempotency behavior.

## Interpret coverage

Reports are written to `coverage/index.html`, `coverage/coverage-summary.json`
and `coverage/coverage-final.json`. The regular gate requires at least 90% lines,
78% branches, 88% functions and 87% statements overall. The configuration sets
stricter thresholds for some packages and modules.

`test:coverage:full` requires 100% for all four metrics after applying only the
[reviewed counter exceptions](coverage-exceptions.md). Its report shows raw and
adjusted totals separately. Exceptions bind their source and dependencies by
hash. A changed source, executed excluded counter, missing counter or ambiguous
location invalidates the proof. The raw coverage file stays unchanged. Modules
are not dropped from measurement to make the gate pass.

The percentages measure runtime TypeScript. Type-only declarations, Rust,
WebAssembly and JavaScript evaluated inside QuickJS have separate checks and
are outside those percentages. Coverage does not establish correct behavior for every input or live provider
readiness. Native and platform acceptance require separate runs.

The tooling suite tests the coverage scripts themselves. It checks malformed
reports, changed proof inputs, executed exceptions, missing modules, process
coverage and platform-report merging. Keep these checks when changing coverage
configuration.

Coverage capture and platform merging remove their previous output files before
validating a new run. A failed attempt leaves no earlier success report in place.

## Check native and platform behavior

The local Workers suite runs compiled packages in Workerd. It covers Cloudflare
Durable Object SQLite transactions, session reopen, a scripted conversation with
a tool call, and inline and remote Code Mode. Cloudflare's Durable Object is the
platform storage and execution container. It does not require an Ark object host.

The Environments daemon has its own Rust tests. Local integration checks use the
current platform. PTYs require Unix on the remote machine. Windows-only cases
can be skipped on Linux. A skip is not a passing platform check.

Release CI builds Linux, macOS and Windows for x64 and arm64. Android is
cross-compiled for both architectures. x64 emulator acceptance uses API 24 and
36; arm64 devices and other versions require their own runs. See
[release builds](releases.md) for the native build process.

Remote SSH acceptance is opt-in. It requires a disposable host and trusted host
keys. Use the [Environments semantics](../packages/environments/docs/semantics.md)
and acceptance command in the behavior map before running it. Live model
requests and interactive OAuth acceptance also require separate credentialed
runs. Offline HTTP and WebSocket fixtures verify the adapter contracts without
claiming that a provider account is configured.
