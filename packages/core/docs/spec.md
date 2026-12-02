# Core contracts

Core owns shared utilities, schemas, observable state and the shared Store engine. It depends on Telemetry and has no dependency on
Durable, model providers or a UI package.

## Contexts

A Context carries cancellation, scoped values and explicit telemetry. Derived
contexts retain their parent values unless a derivation replaces the relevant
value. Cancellation is cooperative. Removing an abort signal does not remove
other context values. Linked cancellation must release listeners when ownership
ends.

## JSON revisions

Supported JSON consists of finite numbers, strings, booleans, null, dense arrays
and objects with supported own values. Values must form a tree. JSON copying
validates its input and creates detached containers.

A tracked change has a private draft. Preparing a change produces a candidate
revision and replay operations. Only adoption publishes that revision. Aborted,
consumed and stale preparations cannot be reused as new commits.

Operation paths reject dangerous property segments. Changes to those properties
must use a supported ancestor replacement. Replay preserves operation order.
Tracked revisions retain unchanged published containers where sharing is valid.

## Schema checks

Schema validators read declared properties through ordinary JavaScript lookup.
A required field can be inherited. Array positions are checked by index, including
empty positions, which are read as `undefined`. An unconstrained item can accept
that value. Validation does not fill the caller's array or add own properties.

A schema check does not establish that a value is an owned JSON tree. JSON
copying and data predicates apply their own rules for dense arrays, own fields
and accessors. For example, a schema can read an inherited message field while
`isMessageData()` rejects it.

## Watches and output

Watch feeds preserve ordered delivery, bound retained change frames and can
replace unavailable incremental history with a full value. Stopping or ending a
watch releases its ownership. Context cancellation ends the attached watch.

Output limits bound retained bytes and lines. Streaming decoders preserve UTF-8
characters split across chunks. Progress buffering belongs to its caller and
does not persist an agent checkpoint.

## SQLite

SQLite adapters implement the shared asynchronous database contract. Transactions
and connection operations follow adapter ordering. Schema migration runs through
that contract. The Node and Cloudflare adapters retain their platform-specific
binding behavior.

Statements with a varying bound limit use `BOUND_LIMIT` (`LIMIT +?`) so SQLite
can reuse their preparation across row counts. A fixed first-row query uses
`LIMIT 1` and binds only its filter values.

Applications own database connections. A storage adapter built on a connection
does not acquire ownership of unrelated applications using the same connection.

## Shared Store

The Store owns allocation, commit ordering, table migrations, document history,
read tracking and optional outbox recording. Preparing or validating a write
does not publish it. A successful transaction precedes adoption and notification.
Grouped commits retain ordered receipts and stop at a refused write. SQL
failures roll the transaction back.

Owner claims prevent overlapping use of the same table or document namespace.
Adapters release their claims when closed. They do not close an application-owned
Store. Schema and observable-state definitions belong to Core so the Store does
not import an object host or an agent runtime.

Durable uses the Store through `StoreStorage`. Several adapters can share one
Store under distinct owner names. The Store orders their transactions and keeps
claims active until each adapter closes. It does not run an agent or object host.
