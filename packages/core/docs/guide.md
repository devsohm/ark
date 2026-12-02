# Use shared runtime utilities

Use Core when code needs cancellation, JSON revisions, observation or SQLite
without starting an object host or agent runtime.

Create a cancellation scope for a group of operations:

```ts
import { BACKGROUND_CONTEXT, withCancel } from "@ark/core/context";

const scope = withCancel(BACKGROUND_CONTEXT);
try {
	await runOperation(scope.context);
} finally {
	scope.cancel();
}
```

`runOperation` is application code. It must honor the supplied cancellation
signal. A scope does not forcibly stop JavaScript that ignores cancellation.

Prepare and publish a JSON revision:

```ts
import { track } from "@ark/core/json-changes";

const counter = track({ count: 0 });
const change = counter.beginChange();
change.state.count += 1;
const prepared = change.prepare();
counter.adopt(prepared);
console.log(counter.value.count); // 1
```

Preparation leaves the published value unchanged. The owner persists the prepared
operations when persistence is required, then adopts the revision. This ordering
belongs to the owner. Core does not create a storage transaction automatically.

For a local database, import `openNodeSqliteDatabase` from
`@ark/core/sqlite/node`. Close the database after every component that uses it.
For Cloudflare, pass an existing SQLite-backed storage binding to
`DurableObjectSqliteDatabase` from `@ark/core/sqlite/cloudflare`.
