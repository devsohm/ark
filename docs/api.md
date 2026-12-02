# Package documentation

The package pages list project exports from each root entry. Public declaration files contain exact signatures and external re-exports. Each package's package.json lists its supported subpath imports.

| Package             | Start here                                   | API reference                                   | Specification                                      |
| ------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------- |
| `@ark/core`         | [README](../packages/core/README.md)         | [Exports](../packages/core/docs/api.md)         | [Contracts](../packages/core/docs/spec.md)         |
| `@ark/ai`           | [README](../packages/ai/README.md)           | [Exports](../packages/ai/docs/api.md)           | [Contracts](../packages/ai/docs/spec.md)           |
| `@ark/durable`      | [README](../packages/durable/README.md)      | [Exports](../packages/durable/docs/api.md)      | [Contracts](../packages/durable/docs/spec.md)      |
| `@ark/codemode`     | [README](../packages/codemode/README.md)     | [Exports](../packages/codemode/docs/api.md)     | [Contracts](../packages/codemode/docs/spec.md)     |
| `@ark/telemetry`    | [README](../packages/telemetry/README.md)    | [Exports](../packages/telemetry/docs/api.md)    | [Contracts](../packages/telemetry/docs/spec.md)    |
| `@ark/environments` | [README](../packages/environments/README.md) | [Exports](../packages/environments/docs/api.md) | [Contracts](../packages/environments/docs/spec.md) |

## Tutorials and guides

- Core: [shared contexts, changes and databases](../packages/core/docs/guide.md) and the [shared Store](../packages/core/docs/store.md).

- Durable: [documents, tools, tasks, and recovery](../packages/durable/docs/tutorial.md).
- Environments: [operation semantics](../packages/environments/docs/semantics.md) and [daemon protocol](../packages/environments/docs/protocol.md).
- Code Mode: [Cloudflare example](../packages/codemode/examples/cloudflare/README.md).

## Work on the toolkit

Read the [architecture overview](architecture.md), [installation](install.md), [testing](testing.md), [release builds](releases.md), and [contributing](contributing.md).
