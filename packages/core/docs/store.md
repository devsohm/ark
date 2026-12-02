# Use the shared Store

The Store persists typed tables and versioned documents. It owns allocation,
commit ordering, schema migration, claims and optional outbox recording. It does
not start an object host, agent runtime, HTTP server or plugin loader.

Table and column-set indexes accept nonoptional Boolean columns for equality
lookups. Keys and sorted orders still require their ordered scalar types.
Row insertion reads own fields: a missing `constructor` or `toString` column
uses its declared default or optional-field rule, rather than a prototype value.

Text comparisons use the text SQLite stores. Compiled `inArray` filters replace
unpaired UTF-16 surrogates with the replacement character before encoding their
values as a JSON list. Valid Unicode text, numeric values and Boolean values
keep their existing comparison behavior.

Table `rows()` reads batches of at least 100 rows. If the query's `inArray` lists
contain more values, the batch size grows to that total, including lists nested
inside Boolean conditions or `exists`. Each SQL page binds the lists again;
larger batches reduce repeated binding without changing the query's order.
A batch can read one extra row to determine whether another page exists, so a
large list increases the work and memory before the first row is yielded.
Use `page(query, limit, context)` when you need a smaller, explicit batch size.

Cursor bounds are applied before filter ranges so SQLite can seek to the next
page. Columns fixed to the cursor's value do not need another cursor comparison.
For an order starting with a list of keys, a bounded read separates boundary
keys from the keys between them. The parts share materialized lists and one
overall order and limit. This avoids reading earlier pages again while keeping
the same result and cursor rules.

An outbox handle belongs to one enabled period. After recording is switched off
and on again, trimming through an older handle leaves the new outbox unchanged.
A cancelled switch that has not reached its queue turn leaves recording intact.

## Open and close a Store

```ts
import { BACKGROUND_CONTEXT } from "@ark/core/context";
import { openNodeSqliteDatabase } from "@ark/core/sqlite/node";
import { openStore, sqliteBackend } from "@ark/core/store";

const database = await openNodeSqliteDatabase("application.sqlite");
const store = await openStore(sqliteBackend(database), BACKGROUND_CONTEXT);
try {
	console.log(store.lastSeq);
} finally {
	await store.close(BACKGROUND_CONTEXT);
}
```

The Store takes ownership of its database. Close components using the Store
before closing the Store itself.

## Use it with Durable

Open `StoreStorage` from `@ark/durable/storage/store` with the Store, an owner
name and a Context. Durable records, tasks, submissions and document history
then use that owner's tables and document namespaces. The adapter releases its
claims on close and leaves the Store open.

Durable also provides independent memory, SQLite, JSONL, IndexedDB and Cloudflare
SQLite adapters. A Store is useful when several owners need one shared commit
and archive system. It is not required for the other adapters.

## Share a Store across owners

Use a distinct owner name for each `StoreStorage` instance. The adapters share
allocation and the transaction queue, while their records and document claims
stay separate. Close each adapter before closing the Store. A closed adapter's
records remain available when its owner is reopened.

Store archives and outbox batches preserve its records and document history.
The Store's address schemas and host-key columns are data formats. They do not
create or connect a running object host.

## Preserve the storage contract

Keep checkpoint state and its related records in one commit. Preserve receipt
ordering during grouped commits. Do not publish prepared state before its
transaction settles. Ownership claims must remain active until admitted work
drains. These rules matter when an adapter is moved or replaced.
