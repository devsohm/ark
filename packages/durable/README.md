# @ark/durable

Durable conversations, tasks, storage and execution environments for agent applications.

The [tutorial](docs/tutorial.md) runs a document transaction, a conversation with a tool, and a task with a checkpoint.

The [contracts](docs/spec.md) describe record ownership, document lifetimes, scheduling, extensions, settings, and storage recovery.

The [submission reference](docs/submissions.md) explains admission, queue boundaries, cancellation, notifications and recovery.

The [suspendable tool reference](docs/tool-parking.md) covers saved waits, signals, gates, wrappers and cleanup.

The [telemetry reference](docs/telemetry.md) describes spans, propagation, metrics and recorded content.

The [task ownership reference](docs/task-ownership.md) explains joins, cancellation, background work and recovery.

The [scheduling guide](docs/scheduling.md) explains phase commits, saved waits, registry changes and host wakeups.

Create a conversation without a model or network connection:

```ts
import { BACKGROUND_CONTEXT } from "@ark/core/context";
import { createSession, MemoryStorage } from "@ark/durable";

const session = createSession(new MemoryStorage());
try {
	const conversation = await session.commit(
		(tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
		BACKGROUND_CONTEXT,
	);
	console.log(conversation.id);
} finally {
	await session.close(BACKGROUND_CONTEXT);
}
```

```text
2
```

The package root exports `createSession`, `defineDoc`, `defineDocFamily`, `defineEntry`, `defineTask`, `MemoryStorage`, and their types. Memory storage commits mixed record batches atomically. It supports indexed scans, fork-aware conversation history, document revisions, retirement, and detached reads.

A Session prepares transactions in order. Immediate commits publish confirmed durable batches after storage settles, even if the storage call rejects. Deferred document commits publish in memory and are stored before a dependent commit, at their deadline, or during close. Document drafts support structural updates, checkpoints, version conversion, retirement, and replacement. Snapshots expose published values. Document watches and observers follow the same address through retirement and recreation. Closing a Session stops observation and waits for admitted work before closing storage. A storage failure closes the Session.

`@ark/durable/environments` exports portable filesystem and shell contracts, result helpers, UTF-8 decoding and line scanning. Line scans report raw byte offsets and decoded sizes without retaining the file.

`@ark/durable/environments/node` exports `NodeExecutionEnv`. It provides file operations, streaming readers, paged directory readers, file watches, shell commands and direct process execution. Commands support cancellation, timeouts, output callbacks and raw output spills.

`@ark/durable/storage/sqlite` exports `SqliteStorage` and the SQLite schema initializer. It accepts the asynchronous SQLite database contract from `@ark/core/sqlite`. Indexed record queries, document history, and sequence allocation use atomic transactions. Schema prefixes isolate applications in one database.

`@ark/durable/storage/sqlite/node` opens file-backed or in-memory storage with Node SQLite. `@ark/durable/storage/sqlite/cloudflare` opens storage on a SQLite-backed Durable Object.

`@ark/durable/storage/store` exports `StoreStorage`. It keeps Durable records and document history in the shared Store from `@ark/core/store`. Open the Store, then call `StoreStorage.open(store, owner, context)`. Each owner has separate tables and document claims. Closing storage releases its claims and leaves the Store open for the application to close. Store exports, imports, and outbox replay include this data.

`@ark/durable/storage/jsonl` opens portable file-backed storage. It writes document and live-task sidecars before publishing each commit in `main.jsonl`. Reopening discards torn final lines and unconfirmed tails, replays confirmed commits, and rejects corruption. Current-only document history and terminal-task sidecars are reclaimed after publication. With `fsync: true`, storage flushes sidecar contents and new or replaced filenames before the main marker. Opening storage also flushes newly created directories and the storage directory. A failed directory flush prevents publication and poisons the writer. The main marker itself is not flushed for every commit, so this option does not guarantee every acknowledged tail commit survives host failure.

Custom filesystem implementations must provide `flushDir(path, context)` to persist directory entries. The Node environment implements it directly. Remote environments require a daemon advertising the `fsyncdir` feature; older daemons return `not_supported`.

`@ark/durable/storage/jsonl/node` supplies the local Node filesystem. A directory belongs to one writer.

Tasks are created inside Session transactions with explicit ownership. Creating a task and its documents is atomic. An owner that is cancelled or finishing cannot create new owned work. Terminal settlement retires the task's documents.

`AgentDoc` stores conversation choices. `configure` updates those choices by name. `ProviderDoc` stores a stable provider session ID and gives each fork a fresh ID. `UsageDoc`, `InboxDoc`, and `LiveDoc` store accounting, queued submissions, and running progress.

Compaction settings can apply to one conversation. For example, `await conversation.configure({ compaction: { enabled: false } }, context)` disables its automatic compaction. Set `compaction: null` to use the runtime settings again. Settings persist and are inherited by child conversations and forks. See the [compaction rules](docs/spec.md#conversation-compaction-settings) for model overrides and validation.

The [compaction guide](docs/compaction.md) covers selection, queued placement, retries, accounting and recovery.

`ToolTask` executes model and nested tool calls. It records arguments and replay policy before execution, streams bounded progress, validates structured results, and stores nested results in task-scoped documents. Interrupted calls run again only when both the recorded and current policies allow safe replay.

The [tool execution guide](docs/tool-execution.md) explains argument hooks, result channels, progress, nested calls and replay.

`Runtime.open(storage, options, context)` connects models, an extension registry, settings and execution environments. Conversations accept input, continue interrupted runs, queue follow-ups, fork history, compact context and expose committed views through observers and watches. The scheduler executes phases, joins owned work, handles cancellation and sleep, and restores checkpoints after reopening. Generation, tool execution and compaction use that same scheduler.

The [conversation views guide](docs/conversation-views.md) explains model context, live windows, transcript paging, reconnects and observation cleanup.

`registry.install(extension)` registers an already loaded definition. Installing the same name replaces it at its existing position. `registry.uninstall(extension)` removes that name. Invalid registrations leave the previous snapshot intact. Existing snapshots keep their earlier membership; registry subscribers see successful publications synchronously. The application handles importing extension files and deciding when to reload them. Registry installation does not compile modules or delete saved task and document records.

An agent selects extensions, applies wrappers, and then resolves tool filters. Model-visible tools and tools callable by other tools have separate selections. Deferred tools become model-visible in their load order. A name stored in a conversation can become available again when its extension is reinstalled.

Invocation contexts carry cancellation and explicit telemetry spans. `RuntimeOptions.telemetry` accepts a host-owned root adapter. Public submissions and task phases emit spans; committed entries, settlements, checkpoints, replays and reports emit metadata events. Task and submission records persist adapter-owned trace carriers. Metrics track phase durations, live tasks and report categories. No exporter is installed automatically.

`@ark/durable/tools` provides optional `read`, `write`, `edit` and `bash` factories. The read tool returns file text or an image block as structured output, so other tools and Code Mode can use its result directly. Reads bound their memory use and report continuation separately from file content. Edits and writes serialize mutations of the same canonical file. Shell output streams with bounded retention and a file containing complete output when it exceeds the limits.

The [file and shell tools reference](docs/tools.md) covers arguments, image limits, mutation ordering, result fields, and failures.

`@ark/durable/images` prepares images with Photon. The Node adapter uses an idle worker thread by default. Pass ordinary `Uint8Array` bytes to the worker. Convert a Node Buffer with `Uint8Array.from(buffer)` first because pooled Buffers can fail transfer. The Cloudflare adapter accepts its compiled WebAssembly module.

`@ark/durable/images/fit` validates attachments with a supplied image processor before you store them. `fitImage(bytes, mimeType, limits, processor)` returns a fitted image and notes, or an omission note. `fitImages(content, limits, processor)` preserves text order and returns `unchanged` when every image stays the same. Damaged images are omitted. The byte signature takes priority over the declared MIME type.

Install `createFitImagesExtension(processor)` in the Runtime registry to fit top-level tool results before their commit. Nested callers receive their original results. The hook uses the conversation model's current limits, appends image diagnostics, and keeps the tool's other metadata. A later model change or session reopen does not resize saved images again. The host must call the fitting helpers for user attachments; installing this hook does not change input submission. `imageLimits(model)`, exported by `@ark/durable/tools`, combines per-field model limits with the default limits. The fitting entry does not load Photon itself.

Image reads retain their image block. AI substitutes a placeholder for a model that cannot accept images on each request. The read result's `details.imageUnsupportedByModel` records that model's ID for the UI. It is absent for a vision model. This metadata does not add a warning to the text replayed after a model switch.

`@ark/durable/codemode` provides a script tool and its prompt section. Scripts call nested tools through recorded task keys. A delivery journal restores result order after restart and rejects changed execution paths. Successful scripts commit their conversation store with their result. Model catalog, classifier and image calls are optional. Code Mode does not install MCP.

See the [Code Mode guide](docs/codemode.md) for configuration, replay, model operations and output files.

An extension groups its tools with `namespace: { name, description, instructions? }`.
The prompt lists selected namespaces even before their tools arrive. Scripts read
the longer instructions with `describeNamespace()` and find deferred tools with
`searchTools()`. `namespacesOf(extensions)` maps tool names to their first owning
extension's namespace. Prefix-based namespace options are no longer supported.

`@ark/durable/conformance` provides runner-independent storage and environment checks, a Vitest/Jest assertion adapter, registration helpers and deterministic storage benchmark datasets. Custom storage and environment implementations can run the same checks through their public interfaces.

## Independent runtime and shared storage

The runtime uses `@ark/core` for shared utilities and the Store engine. Durable
owns every storage adapter, including `@ark/durable/storage/store`. Its extension
registry, tools, task scheduler and recovery run without an object host.

Open a shared Store through `openStore` and `sqliteBackend` from
`@ark/core/store`. Pass it to `StoreStorage.open(store, owner, context)`. The
application owns and closes the Store. Multiple storage adapters can share it
under distinct owner names.

`registryReader` accepts a `RegistrySource<T>` with a current value and detachable
observations. Applications can supply any source with that contract. The reader
does not load files or replace the extension registry.

## Browser storage

`@ark/durable/storage/indexeddb` exports `IndexedDbStorage`. Call `IndexedDbStorage.open(name)` in a browser, then pass the result to `createSession` or `Runtime.open`. Each commit uses one IndexedDB transaction for records, document revisions and allocation counters. Close storage before deleting its database with `IndexedDbStorage.delete(name)`. Use one application owner per database.

Runtime requests use Ark attribution by default. `Runtime.open` accepts an `identity` option; request-level identity fields take precedence. The model collection can be supplied directly or through a factory.

[API reference](docs/api.md)

[Generation and recovery](docs/generation.md) explains request phases, partial output, tool rounds and hook tasks.
