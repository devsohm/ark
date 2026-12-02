# Ark architecture

Ark is a toolkit for agent applications. An application chooses storage, models,
extensions, execution environments, and a user interface. The packages provide
those parts without installing an application or selecting its policies.

## Package ownership

The dependency column lists other Ark packages required by each package's
manifest. Subpath imports keep platform adapters separate from portable code.

| Package             | Owns                                                                     | Required Ark packages          |
| ------------------- | ------------------------------------------------------------------------ | ------------------------------ |
| `@ark/telemetry`    | Trace contracts, metrics and recording                                   | None                           |
| `@ark/core`         | Contexts, revisions, observations, schemas, Store and SQLite adapters    | Telemetry                      |
| `@ark/ai`           | Models, providers, authentication, request encoding and response streams | Telemetry                      |
| `@ark/codemode`     | Script VMs, host calls, execution limits and deterministic delivery      | None                           |
| `@ark/durable`      | Sessions, transactions, tasks, agent execution and storage drivers       | Core, AI, Code Mode, Telemetry |
| `@ark/environments` | Filesystem, process, terminal and SSH adapters                           | Core, Durable                  |

Durable uses Core's contexts, revisions, observations, SQLite adapters and shared
Store. All session-storage adapters remain in Durable. The Store backend uses
Core directly. It does not need a remote-object runtime or application server.

The registry reader accepts a current snapshot and an `observe` method. The
application supplies that source when it needs a reader for external registry
changes. `createRegistry()` remains the ordinary extension registry.

The application supplies extension tools to its registry and installs Code Mode
when scripts need to call tools. External protocol clients can supply more tools. Applications provide their own user interface and subscribe to committed state.
The interface does not own tasks or their persistence.

See the [package index](api.md) for supported imports and individual specifications.

## Follow one agent run

1. The application opens storage and passes models and a registry to `Runtime.open()`.
2. A conversation accepts input. Durable records its submission and schedules work.
3. The scheduler selects a task definition and runs its current checkpoint phase.
4. The phase calls the model or a tool outside a Session mutation callback.
5. A Session commit prepares records and document changes. Storage settles the write before the Session publishes the stored revision.
6. Conversation views and watches deliver changes to the application's interface.

| Question                                            | Source owner                                                  | Tests to read first                                                                                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| When does a stored change become visible?           | [Session](../packages/durable/src/session/session.ts)         | [Grouped commits](../packages/durable/test/grouped-commits.test.ts), [publications](../packages/durable/test/session-publications.test.ts)                   |
| Which phase runs after reopening?                   | [Scheduler](../packages/durable/src/tasks/scheduler.ts)       | [Recovery boundaries](../packages/durable/test/scheduler-recovery-boundaries.test.ts), [process recovery](../packages/durable/test/process-recovery.test.ts) |
| How are models, tools, and conversations connected? | [Runtime](../packages/durable/src/runtime.ts)                 | [Runtime state](../packages/durable/test/runtime-state.test.ts), [tool hook boundaries](../packages/durable/test/tool-hook-boundaries.test.ts)               |
| How does a JSON change reach another copy?          | [Delta tracker](../packages/core/src/json-changes/tracker.ts) | [Delta model](../packages/core/test/json-changes-model.test.ts), [array lifecycle](../packages/core/test/json-changes-array-lifecycle.test.ts)               |

## Visibility and crash recovery

Session separates preparing a change from adopting it. This lets failed writes
leave the previously published stored revision intact. Independent commits can
share a storage call while retaining their own sequences and outcomes. Ordered
storage receipts do not themselves publish Session state.

There is an explicit exception to immediate persistence. Eligible document
changes can use deferred commits. Memory observers see those changes before
storage receives them. A later flush persists the held changes. A crash before
that flush can lose them. Do not describe all visible state as already durable.

On reopening, the scheduler reads saved task records and checks the available
definitions. Recovery can leave work blocked by a missing definition or failed
migration. The application calls `resume()` after setup to start scheduling.
Opening a read-only Runtime does not recover or run tasks.

A task checkpoint and a remote effect cannot share one database transaction.
A process can die after a tool succeeds but before its result is saved. Replay
policy, stable request keys, and the tool's own idempotency determine whether
retrying that effect is safe. Durable does not promise exactly-once external
effects.

Memory storage has no persistence across process loss. File and database
backends have their own durability limits. In particular, JSONL's `fsync` option
does not guarantee that every acknowledged final main-file marker survives host
failure. Read the [storage contract](../packages/durable/docs/spec.md#storage-contract)
before choosing a backend.

## Revisions and extension changes

A delta draft is private until preparation and adoption. JSON must be a tree of
supported values with dense arrays. This keeps replay and serialization defined.
The tracker copies assigned containers and retains unchanged published values.
Operations reject dangerous property paths. Edits involving those keys use an
ancestor replacement instead. The [JSON revisions guide](../packages/core/docs/json-changes.md)
describes draft ownership and stream recovery.

Durable's extension registry holds task definitions, tools, hooks, and prompt
sections. Applications import extension definitions and install or uninstall them while the runtime is open. File discovery, compilation and module reloading belong to the application.
Replacing a task definition does not replace already committed task records.
The scheduler handles version compatibility at the next phase boundary.

## Change the owner of the behavior

Start with the owning package's specification and its closest existing test.
For a storage driver, run the shared storage conformance cases. For a provider,
assert the encoded request and decoded stream through its adapter. For task or
reload changes, test both success and interrupted recovery.

Keep platform setup in adapters and persistence decisions in Session and storage.
Add a helper when it makes an ownership rule clearer or serves several callers.
A large file alone is not a reason to add another layer. Use the
[contribution guide](contributing.md) for comments and change scope, and the
[testing guide](testing.md) for focused and complete verification commands.
