# Core

`@ark/core` contains the shared storage engine and utilities used by Durable and framework adapters. It does not
depend on the agent runtime.

| Import                        | Provides                                                                |
| ----------------------------- | ----------------------------------------------------------------------- |
| `@ark/core`                   | Context functions, strict JSON helpers and observation types            |
| `@ark/core/context`           | Cancellation, scoped values and telemetry propagation                   |
| `@ark/core/json`              | JSON types, validation and detached copies                              |
| `@ark/core/json-changes`      | Immutable revisions, tracked edits, operations and replay               |
| `@ark/core/watch`             | Bounded JSON and native-value watch feeds                               |
| `@ark/core/observation`       | Synchronous observer and detachable observation types                   |
| `@ark/core/output`            | Bounded text, streaming UTF-8 decoding and progress pacing              |
| `@ark/core/store`             | Shared Store, tables, document history, commits, ownership and archives |
| `@ark/core/contracts`         | Schema declarations, fingerprints and address data                      |
| `@ark/core/data`              | Shared errors, validation and principal values                          |
| `@ark/core/state`             | Observable values and shared publication batches                        |
| `@ark/core/sqlite`            | Database contracts, schema validation and migrations                    |
| `@ark/core/sqlite/node`       | Node SQLite connections                                                 |
| `@ark/core/sqlite/cloudflare` | Cloudflare SQLite connections                                           |

The portable imports do not load the Node SQLite adapter. Applications own and
close the database connections they open.

Read the [guide](docs/guide.md), [API reference](docs/api.md) and
[specification](docs/spec.md). The [JSON revisions guide](docs/json-changes.md)
explains draft ownership and replay. The [output reference](docs/output.md)
describes text windows, UTF-8 streams and progress pacing.

Run the package tests from the workspace root with
`npx vitest run packages/core/test`.

The [Store guide](docs/store.md) explains ownership, shared transactions and
how Durable adapters share a Store while keeping separate owner namespaces.
