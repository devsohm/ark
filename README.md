# Ark

Ark is a TypeScript framework for agents that keep their conversations, task checkpoints, and application state in storage. Your application chooses the models, tools, extensions, storage, and interface. Ark connects those parts and recovers saved work after a restart.

Use Ark to build a coding agent, a chat bot, a background worker, or a service with several agents. The same Runtime can manage several conversations. You can also use AI, Core, Code Mode, or Telemetry without opening an agent Runtime.

This repository contains six library packages. Applications own their interface, routes, access control, credential storage, extension file discovery, and deployment. The current package version is `0.1.0-rc.1`.

## Start here

- [Install the toolkit](docs/install.md) describes package archives and application setup.
- [Run documents, conversations, and tasks](packages/durable/docs/tutorial.md) is the executable introduction.
- [Understand the architecture](docs/architecture.md) explains package ownership, commits, and recovery.
- [Browse the documentation](docs/api.md) links each package's API and specification.
- [Test the toolkit](docs/testing.md) explains complete checks, focused tests, and coverage limits.

The sections below describe what the framework provides and which guide to read for each part.

## Packages and dependencies

| Package                                                | What it provides                                                                                                             | Required Ark packages          |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| [`@ark/durable`](packages/durable/README.md)           | Sessions, conversations, tasks, document transactions, agent execution, extensions, tools, and storage adapters.             | Core, AI, Code Mode, Telemetry |
| [`@ark/ai`](packages/ai/README.md)                     | Model catalogs, provider requests, streaming replies, authentication, images, classifiers, and scripted providers for tests. | Telemetry                      |
| [`@ark/core`](packages/core/README.md)                 | Cancellation contexts, JSON changes, observations, schemas, SQLite helpers, and the shared Store engine.                     | Telemetry                      |
| [`@ark/codemode`](packages/codemode/README.md)         | JavaScript execution in QuickJS, tool calls, execution limits, output, and deterministic result delivery.                    | None                           |
| [`@ark/environments`](packages/environments/README.md) | Local and SSH filesystems, processes, file watches, terminals, and a native daemon.                                          | Core, Durable                  |
| [`@ark/telemetry`](packages/telemetry/README.md)       | Trace and metric contracts, typed schemas, adapters, and local recording.                                                    | None                           |

Durable's portable execution code depends on Core, not an object-host package. All Durable storage adapters live in Durable. The shared Store engine lives in Core. Code Mode remains a separate package, with its durable agent integration in `@ark/durable/codemode`.

Platform imports are separate. For example, `@ark/durable/storage/sqlite/node` opens Node SQLite, while `@ark/durable/storage/sqlite/cloudflare` accepts Cloudflare Durable Object SQLite storage. Use supported package exports rather than private files in `src` or `dist`.

## Build and install

Ark uses ECMAScript modules. Package manifests require Node.js 22.19 or later. Repository release checks use Node.js 26.10 and Rust 1.98.1. The native daemon needs Rust when you build it. An application that uses a packaged binary does not need Rust.

From this repository, build the TypeScript packages with:

```sh
npm ci
npm run build
npm run check
```

To build the environment daemon and create installable archives, run:

```sh
npm run build:daemon --workspace @ark/environments
npm run pack -- release/packages
npm run verify:packages -- release/packages
```

The output directory must be empty before packing. It receives six package archives, a local-file dependency manifest, installation instructions, and checksums. Run `npm install` in that directory to install the archive set. Applications can copy the archives and their `file:` dependency entries into an existing project. An npm publication is not required.

The archive built on your machine contains its native target. The release workflow can combine binaries for several targets. See [release builds](docs/releases.md) for the commands, target matrix, and installed-consumer checks.

## Run an agent without credentials

This example runs a complete conversation with the scripted provider. It needs no provider account or network request. Run it in this built workspace or an application that has installed the package archives.

```ts
import { createModels, fauxAssistantMessage, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { createRegistry, MemoryStorage, Runtime } from "@ark/durable";

const scripted = fauxProvider();
scripted.setResponses([fauxAssistantMessage("Hello from Ark.")]);

const models = createModels();
models.setProvider(scripted.provider);
const model = scripted.getModel();
const registry = createRegistry();
const runtime = await Runtime.open(new MemoryStorage(), { models, registry }, context);

try {
	const conversation = await runtime.root(context, {
		agent: { model: { provider: model.provider, modelId: model.id } },
	});
	const submission = await conversation.submit({ type: "input", content: "Say hello." }, context);
	const result = await submission.wait(context);
	console.log(result.status);
} finally {
	await runtime.close(context);
}
```

Expected output:

```text
done
```

`submission.wait()` returns the submission's settled record. Read the conversation's entries or subscribe to its view to display the assistant's text. `MemoryStorage` keeps this example in memory. Choose persistent storage when work must survive process loss.

The [Durable tutorial](packages/durable/docs/tutorial.md) adds a typed document, a tool, a task with checkpoints, and restart recovery. The [AI guide](packages/ai/README.md) shows real provider setup.

## How the runtime works

```mermaid
flowchart TD
	App[Your application] --> Runtime[Durable Runtime]
	App --> Registry[Extension registry]
	Registry --> Runtime
	Runtime --> Tasks[Task scheduler]
	Tasks --> AI[AI model requests]
	Tasks --> Tools[Tools and execution environment]
	Tasks --> Session[Session transactions]
	Session --> Storage[Selected storage backend]
	Session --> Views[Conversation and document observations]
	Views --> App
```

The main concepts have distinct jobs:

| Concept               | Meaning                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `Session`             | Coordinates transactions, stored records, document drafts, publication, and observation. It can be used without a model. |
| `Runtime`             | Adds the scheduler and agent execution to a Session. It connects the registry, models, settings, and environments.       |
| Conversation          | A history with an agent configuration. It accepts input, supports forks and compaction, and exposes committed views.     |
| Submission            | The receipt for input, a request to continue, or a passive history write. It can be queued, placed, or settled.          |
| Entry                 | A stored history record with model messages, application data, context edits, or a context head marker.                  |
| Document              | Typed JSON state addressed by kind, scope, and an optional family key. Changes use a base or JSON operations.            |
| Task                  | Work with a saved definition name, version, input, checkpoint, ownership, and execution state.                           |
| Extension             | An imported definition that contributes tools, tasks, hooks, prompt sections, or wrappers.                               |
| Execution environment | The filesystem and process operations a tool can use. The application selects or constructs it.                          |

One agent run follows this sequence:

1. The application opens storage and calls `Runtime.open()` with models and a registry.
2. A conversation accepts a submission. A transaction stores the input and creates work.
3. The scheduler runs the task's saved phase. Generation builds model context from entries and active extensions.
4. The model returns an answer or tool calls. Tools execute through the configured environment and extension APIs.
5. Transactions store checkpoints, results, document changes, and submission settlement. Observers receive the published state.
6. On restart, the Runtime reads saved work. After application setup, `runtime.resume()` starts recovered scheduling.

The built-in generation, tool, and compaction tasks use the same task system as application tasks. Custom tasks do not require a model request.

## Durability and recovery

Immediate Session commits prepare changes privately, wait for storage, and then publish stored state. A failed transaction does not adopt its uncommitted drafts. Independent transactions can share a storage call while retaining their own commit sequences and outcomes.

Deferred commits are an explicit exception. Eligible document changes can become visible in memory before storage receives them. A dependency, persistence deadline, document unload, or orderly close flushes held changes. A crash before the flush can lose those changes. The default progress persistence window is 1,000 milliseconds.

Tasks can run, wait for children, sleep until a time or signal, complete, or become blocked. Recovery checks the installed task definition and its version. A missing definition, a newer stored version, or a failed migration can block work instead of running incompatible code.

Durability does not make an external effect exactly once. A process can stop after a remote action succeeds and before its result is saved. Tools declare whether replay is safe. Stable request keys and idempotent external operations remain necessary where repeating an effect would be harmful.

A tool can return a saved wait or sleep with a checkpoint. The scheduler resumes that call after its wake condition. This differs from leaving a JavaScript promise alive across a process restart.

Read [task ownership](packages/durable/docs/task-ownership.md), [scheduling](packages/durable/docs/scheduling.md), and [tool parking](packages/durable/docs/tool-parking.md) for cancellation, child joins, replay, signals, and version changes.

## Storage backends and session formats

Every backend implements Durable's `Storage` contract. Sessions use conversations, entries, tasks, submissions, and document records. Storage handles ordered commit receipts, accepted prefixes, scans, document history, and close behavior.

| Backend           | Import or constructor                                                          | Storage and intended use                                                                              |
| ----------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Memory            | `MemoryStorage` from `@ark/durable`                                            | In-process records for tests or temporary sessions. Process loss discards them.                       |
| Node SQLite       | `openNodeSqliteStorage` from `@ark/durable/storage/sqlite/node`                | A local SQLite database with record tables, document revisions, indexes, and schema migrations.       |
| Portable SQLite   | `SqliteStorage` from `@ark/durable/storage/sqlite`                             | An implementation of Core's asynchronous SQLite database contract.                                    |
| Cloudflare SQLite | `openDurableObjectSqliteStorage` from `@ark/durable/storage/sqlite/cloudflare` | SQLite supplied by a Cloudflare Durable Object. The application owns the Worker and object lifecycle. |
| JSONL             | `JsonlStorage` from `@ark/durable/storage/jsonl`                               | A filesystem adapter and directory with `main.jsonl`, document sidecars, and live-task sidecars.      |
| Node JSONL        | `openNodeJsonlStorage` from `@ark/durable/storage/jsonl/node`                  | JSONL with the local Node filesystem supplied for you. A directory belongs to one writer.             |
| IndexedDB         | `IndexedDbStorage` from `@ark/durable/storage/indexeddb`                       | Browser object stores for records, indexes, metadata, and document revisions.                         |
| Shared Store      | `StoreStorage` from `@ark/durable/storage/store`                               | Durable records and document history in Core's Store. Owner names isolate tables and claims.          |

For example, replace the memory backend in the example with:

```ts
import { openNodeSqliteStorage } from "@ark/durable/storage/sqlite/node";

const storage = await openNodeSqliteStorage("./agent.sqlite");
```

Pass that `storage` to `Runtime.open()`. Close the Runtime before the process exits. To continue saved work, reopen the same storage, install compatible extension definitions, and call `runtime.resume()` after setup.

JSONL is a storage backend, not an automatic copy of a SQLite session. Its main file contains commit markers and table records. Sidecars contain document revisions and live-task records. Recovery discards torn final lines and unconfirmed tails, and rejects corrupt confirmed data. `fsync: true` flushes sidecars before the main marker, but does not guarantee that every acknowledged tail marker survives host failure.

SQLite stores structured records in tables rather than one JSONL file per conversation. IndexedDB uses browser object stores. Documents provide the framework's application state; a memory backend and an agent's persistent memory are different concepts.

See the [storage contract](packages/durable/docs/spec.md#storage-contract), [shared Store guide](packages/core/docs/store.md), and [conformance API](packages/durable/docs/api.md). New backends can run the shared cases from `@ark/durable/conformance`.

## Extensions, hooks, and prompt sections

`createRegistry()` creates the extension registry and includes the built-in tasks. `registry.install(extension)` adds an imported extension definition. `registry.uninstall(extension)` removes that definition. Applications can change the registry while a Runtime is open.

An extension can contain:

- Tools with parameter schemas, execution functions, replay policies, output limits, and optional structured results.
- Tasks with named phases, saved checkpoints, an abort handler, and optional version migration.
- Hooks that inspect or change generation, tool execution, or compaction.
- Prompt sections that render from the current agent, environment, documents, and previously shown sections.
- Wrappers that change an existing tool or prompt section.
- Namespace metadata that describes related tools to Code Mode and discovery.

The built-in hook points are:

| Hook                    | When it runs                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `beforeRequest`         | Before generation sends model messages. A hook can replace the message list.                     |
| `beforeProviderRequest` | After the provider request is encoded. A hook can replace the payload.                           |
| `afterResponse`         | After a model response arrives and before generation classifies the result.                      |
| `onYield`               | When generation has an answer. A hook can request continuation or task-based review.             |
| `afterTools`            | After the tool round. A hook can start tasks whose decisions affect continuation.                |
| `afterRun`              | After an answered or terminated run. A hook can start work that must finish before the run ends. |
| `beforeTool`            | Before a tool executes. A hook can change arguments, block the call, or request a saved sleep.   |
| `afterTool`             | Before a tool result is finalized. A hook can replace the result.                                |
| `beforeCompact`         | Before summarization. A hook can decline compaction or supply a summary.                         |

`defineExtension()`, `defineTool()`, `hook()`, `hookTask()`, `section()`, `wrapTool()`, and `wrapSection()` describe these contributions. Conversations select extensions and tools through their agent configuration. Registry installation alone does not force a tool into every model request.

The registry handles definitions, not files. Your application imports an extension module, then installs its definition. If users drop files into a directory, the application supplies discovery, module loading, and reload policy. Ark does not need a compiler to install an already imported object.

`registryReader()` adapts an observable snapshot source to the reader contract. Its `RegistrySource<T>` requires `value` and `observe()`. It does not require `watch()`. This restriction concerns the registry adapter only. Conversation and document watches remain available.

See [extension contracts](packages/durable/docs/spec.md#extensions-and-tools), [generation](packages/durable/docs/generation.md), and [tool execution](packages/durable/docs/tool-execution.md) for ordering, error handling, and invocation lifetimes.

## Tools, subagents, and agent settings

`@ark/durable/tools` provides read, write, edit, Bash, and PowerShell tool factories. `createCodingTools()` groups read, write, edit, and Bash. The application supplies an execution environment and decides which tools an agent can use.

File tools handle path resolution, bounded reads, image attachments, and ordered mutations to the same canonical file. The edit tool returns both a display diff and a unified patch. Shell tools retain bounded output and can spill complete output to a file. Image preparation adapters can resize, convert, and orient images before storage.

Tools support parallel or sequential execution. Runtime settings choose the default, and individual tools can require sequential execution. Nested tools have saved call keys and results. Caller permissions distinguish tools offered to a model from tools callable by another tool.

Subagents can be built from owned conversations and tasks. Ownership controls cancellation, joins, and background work. Applications choose the subagent instructions, models, tools, and communication format. The framework does not install a preconfigured subagent tool.

Conversation configuration includes the selected model, thinking level, extensions, tools, instructions, working directory, maximum turns, and compaction policy. Runtime settings also control retries, streaming, tool execution order, steering, follow-up queues, progress persistence, retention, failed-run policy, and restart limits.

Input can steer an active run, wait as follow-up input, or be rejected while busy. Passive writes add application entries without necessarily starting generation. A request to continue can restart an idle conversation without appending another user message. See [submissions](packages/durable/docs/submissions.md) for their exact states.

See [tools and images](packages/durable/docs/tools.md), [compaction](packages/durable/docs/compaction.md), and [Runtime settings](packages/durable/docs/spec.md#settings-and-host-adapters) for options and defaults.

## Models and authentication

`@ark/ai` separates a model catalog from provider request implementations. A `Models` collection resolves authentication and dispatches chat, image, and classifier operations. Applications can use separate collections and inject credential and model stores.

Chat operations expose text, thinking, tool-call updates, and a final assistant message. Transcripts retain system and tool changes. Provider adapters preserve supported changes in the conversation or fold them into the request format the endpoint accepts.

The package includes adapters for OpenAI Chat Completions and Responses, Azure Responses, legacy Codex, Anthropic Messages, Google, Vertex, Bedrock, Mistral, image generation, classifiers, and a serialized message transport. Provider factories and catalogs describe endpoint-specific capabilities. A Workers AI binding adapter accepts an injected binding.

Authentication can use explicit keys, documented environment variables, provider-specific credentials, or supported OAuth flows. `models.login()` uses callbacks supplied by the application. The application owns browser opening, prompts, persistence, and user interaction. The `ark-ai` utility can list providers and write login credentials to `auth.json` in its current directory.

Do not infer account access from the model catalog. Catalog entries describe models; availability checks also consider configured authentication and account-specific model lists. Catalog refresh and request authentication have separate contracts.

Read [AI setup](packages/ai/README.md), [authentication](packages/ai/docs/authentication.md), [image generation](packages/ai/docs/images.md), [classifiers](packages/ai/docs/classifiers.md), and [catalog maintenance](packages/ai/docs/catalog.md).

## Code Mode

`@ark/codemode` runs JavaScript in a QuickJS WebAssembly VM. A script can call registered host functions and emit JSON, text, or images. It cannot directly access the host filesystem, network, processes, module loader, or timers. Any such capability comes from functions the application exposes.

The standalone package supports Node worker execution, inline execution, and a remote executor. It returns execution results and changes to a small JSON store. The caller owns persistence for standalone execution.

`createCodemodeExtension()` from `@ark/durable/codemode` connects that sandbox to Durable. It exposes callable tools, discovery, optional model helpers, and saved script state. Durable records result delivery and nested-call receipts so a compatible interrupted script can replay completed calls. Successful store writes commit with the result; failed scripts do not adopt them.

This integration checks its saved module version and sandbox fingerprint before recovery. Recorded execution does not make arbitrary external tool effects safe to repeat. Tool replay policies still apply.

See [Code Mode](packages/codemode/README.md), [durable integration](packages/durable/docs/codemode.md), and the [Cloudflare example](packages/codemode/examples/cloudflare/README.md).

## Files, processes, and terminals

For local Node tools, use `NodeExecutionEnv` from `@ark/durable/environments/node`. It provides files, readers, directory pages, watches, and shell execution without the separate native connection layer.

`@ark/environments` adds daemon-backed local and SSH connections. Its client is TypeScript; its native daemon is Rust. It provides file listing, watches, structured process pipes, interactive terminals, host-key management, and verified daemon deployment.

Readers and process handles belong to the connection session that created them. Reconnecting does not make old handles valid. Watchers restore coverage and report an overflow when changes during the gap are unknown. The application closes shared connections after their users finish.

Pseudo-terminals require a Unix remote system. Windows process support and Unix terminal support are different capabilities. Cross-platform build configuration is not evidence that every feature was exercised on every target.

See [Environments](packages/environments/README.md), [operation semantics](packages/environments/docs/semantics.md), and the [daemon protocol](packages/environments/docs/protocol.md).

## Observations, interfaces, and telemetry

Applications can observe conversation views, document state, task graphs, and commit publications. Conversation windows and `ConversationTranscript` support bounded live history and loading older entries or gaps. The application renders that data in its own terminal, browser, desktop, or messaging interface.

Ark does not bundle a terminal renderer, slash-command menu, application HTTP server, remote-object host, or automatic file-plugin loader. Those are application integrations. Cloudflare storage support remains available without them.

`@ark/telemetry` supplies explicit span and metric interfaces. AI and Durable can emit request, phase, submission, token, cost, and diagnostic metadata through an application-supplied adapter. Request telemetry does not record prompts, generated text, thinking, or tool argument bodies. Error diagnostics can still contain message text, so applications choose their storage and handling policy.

Telemetry does not make agent work durable. Session storage saves the records needed for recovery. Telemetry records how execution proceeds. The application owns the root telemetry adapter and its lifetime.

See [conversation views](packages/durable/docs/conversation-views.md), [Telemetry](packages/telemetry/README.md), and [Durable telemetry](packages/durable/docs/telemetry.md).

## Work on the framework

The repository groups implementation and tests by package:

```text
packages/
  ai/             Model runtime, provider adapters, auth, catalogs
  codemode/       QuickJS execution and host-call protocols
  core/           Contexts, JSON changes, observations, Store, SQLite
  durable/        Agent runtime, tasks, conversations, documents, storage
  environments/   TypeScript client and native daemon
  telemetry/      Spans, metrics, recording, adapter contracts

docs/             Architecture, installation, tests, releases
scripts/          Build, package, and coverage checks
test/             Tooling and installed-runtime checks
```

Each package has its own README, API reference, specification, implementation, and tests. Durable's `conformance` directory contains reusable storage and environment checks for adapter authors. It is separate from `packages/durable/test`, which tests this repository's implementation.

Prepare the isolated Workers test dependencies, then run the complete local verification:

```sh
npm ci --prefix test/workers --ignore-scripts
npm run verify
```

The verification command checks formatting, builds, TypeScript, package boundaries, tooling, source tests, native tests, local Workers scenarios, and installed archives. Build the native daemon for your machine before its integration tests and package checks.

Use these commands for narrower checks:

```sh
npm test -- packages/durable/test
npm run test:tooling
npm run test:coverage:full
npm run format:check
```

Coverage reports distinguish raw execution counters from reviewed unreachable counters. TypeScript percentages do not measure native Rust, WebAssembly, every platform, or live provider behavior. A passing suite does not establish that every possible input or deployment is correct.

Read [testing](docs/testing.md) for prerequisites and coverage proofs, [contributing](docs/contributing.md) for change scope and useful code comments, and [release builds](docs/releases.md) for archive verification.

## Documentation map

| Subject                      | Documentation                                                                                                                                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework setup              | [Installation](docs/install.md), [architecture](docs/architecture.md), [package index](docs/api.md)                                                                                                                                                                       |
| Core state and data          | [Guide](packages/core/docs/guide.md), [JSON changes](packages/core/docs/json-changes.md), [output](packages/core/docs/output.md), [Store](packages/core/docs/store.md)                                                                                                    |
| Agent execution              | [Tutorial](packages/durable/docs/tutorial.md), [generation](packages/durable/docs/generation.md), [submissions](packages/durable/docs/submissions.md), [compaction](packages/durable/docs/compaction.md)                                                                  |
| Extensions and tasks         | [Contracts](packages/durable/docs/spec.md), [tool execution](packages/durable/docs/tool-execution.md), [saved waits](packages/durable/docs/tool-parking.md), [task ownership](packages/durable/docs/task-ownership.md), [scheduling](packages/durable/docs/scheduling.md) |
| Model requests               | [AI](packages/ai/README.md), [constraints](packages/ai/docs/tool-constraints.md), [message transport](packages/ai/docs/message-transport.md), [authentication](packages/ai/docs/authentication.md)                                                                        |
| Script execution             | [Code Mode](packages/codemode/README.md), [durable Code Mode](packages/durable/docs/codemode.md), [Cloudflare example](packages/codemode/examples/cloudflare/README.md)                                                                                                   |
| Native execution             | [Environments](packages/environments/README.md), [semantics](packages/environments/docs/semantics.md), [protocol](packages/environments/docs/protocol.md)                                                                                                                 |
| Observations and diagnostics | [Conversation views](packages/durable/docs/conversation-views.md), [Telemetry](packages/telemetry/README.md), [Durable telemetry](packages/durable/docs/telemetry.md)                                                                                                     |
| Development and distribution | [Testing](docs/testing.md), [contributing](docs/contributing.md), [release builds](docs/releases.md)                                                                                                                                                                      |

## License

Ark is distributed under the [MIT license](LICENSE). Third-party dependencies retain their own licenses.
