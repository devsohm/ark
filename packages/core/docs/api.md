# Core API

The declaration files contain the exact public signatures and types. Package
exports define the supported imports; internal source paths are not public APIs.

`@ark/core/json-changes` also exports `opAt(path, operation)` to apply an
operation below a nonempty path. It returns a rebased operation without changing
the supplied operation or path.

`@ark/core/sqlite` exports `BOUND_LIMIT` for statements with a bound row limit.
First-row statements use a literal limit and require no limit parameter.

| Import                        | Declaration                                         | Main names                                                                                                                                                        |
| ----------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@ark/core`                   | [Root](../dist/index.d.ts)                          | Context functions, `JsonValue`, `copyJson`, `isJsonValue`, observation types                                                                                      |
| `@ark/core/context`           | [Context](../dist/context/index.d.ts)               | `Context`, `BACKGROUND_CONTEXT`, `withCancel`, `withAbortSignal`, `withoutAbortSignal`, `withContextValue`, `withTelemetry`, `cancellationSource`, `forwardAbort` |
| `@ark/core/json`              | [JSON](../dist/json.d.ts)                           | `JsonValue`, `JsonRepresentation`, `CopyJsonOptions`, `copyJson`, `isJsonValue`                                                                                   |
| `@ark/core/json-changes`      | [Changes](../dist/json-changes/index.d.ts)          | `track`, `appendText`, `diffRevisions`, `apply`, `applyImmutable`, operation codecs, `Draft`, `Tracker`, `Prepared`, `Op`                                         |
| `@ark/core/watch`             | [Watch](../dist/watch.d.ts)                         | `Watch`, `NativeWatch`, watch handles, calls and endings                                                                                                          |
| `@ark/core/observation`       | [Observation](../dist/observation.d.ts)             | `NativeObserver`, `NativeObservation`                                                                                                                             |
| `@ark/core/output`            | [Output](../dist/output.d.ts)                       | Output limits, bounded text, UTF-8 helpers and progress buffering                                                                                                 |
| `@ark/core/sqlite`            | [SQLite](../dist/sqlite/index.d.ts)                 | `SqliteDatabase`, `SqliteExecutor`, `SqliteValue`, migrations and schema-prefix validation                                                                        |
| `@ark/core/sqlite/node`       | [Node SQLite](../dist/sqlite/node.d.ts)             | `NodeSqliteDatabase`, `openNodeSqliteDatabase` and connection options                                                                                             |
| `@ark/core/sqlite/cloudflare` | [Cloudflare SQLite](../dist/sqlite/cloudflare.d.ts) | `DurableObjectSqliteDatabase`, `DurableObjectSqliteStorage`                                                                                                       |

The [specification](spec.md) describes ownership and publication rules. The
[guide](guide.md) shows cancellation and tracked changes.

## Shared storage and state

`@ark/core/contracts` exports `schemaFingerprint(schema, name)` for schema identity.
It fingerprints a detached, normalized schema. Field order and display annotations
do not change the result; constraints, defaults and optional fields do. The `name`
argument labels validation errors and does not contribute to the fingerprint.

| Import                                | Declaration                                               | Provides                                                                                                           |
| ------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `@ark/core/store`                     | [Store](../dist/store/index.d.ts)                         | Store lifecycle, SQLite backend, table definitions, document history, migrations, ownership and archive operations |
| `@ark/core/contracts`                 | [Contracts](../dist/contracts/index.d.ts)                 | Schemas, fingerprints, contract declarations and address metadata                                                  |
| `@ark/core/data`                      | [Values](../dist/data/index.d.ts)                         | Errors, validation and principal values used by storage and schema adapters                                        |
| `@ark/core/state`                     | [State](../dist/state/index.d.ts)                         | Constants, mapped observables and observation types                                                                |
| `@ark/core/state/internal`            | [Publication](../dist/state/internal.d.ts)                | Publication batches and source implementations used by framework adapters                                          |
| `@ark/core/telemetry/instrumentation` | [Instrumentation](../dist/telemetry/instrumentation.d.ts) | Validation, Store and derived-state counter definitions                                                            |

Supporting module paths under `store`, `contracts`, `data` and `state` are listed
explicitly in the package exports. Use the declarations at those paths when
implementing a framework integration. Core's root entry remains the small
context, JSON and observation surface. Import Store or platform adapters through
their own paths.

## Core metrics

`CORE_TELEMETRY_SCHEMA` declares the counters used by schema validation, the Store
and derived state. `coreMetrics(metrics)` caches instruments per metrics backend.
`countingOnly(metrics)` attaches a backend to an inactive span context.

Recorded counter names retain their `objects.data`, `objects.store`,
`objects.query` and `objects.derive` prefixes so existing telemetry consumers
keep the same names. These counters do not create or load an object runtime.
