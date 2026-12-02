# Install Ark

Install Ark from the package archives produced by a release build. The archives contain libraries for applications.

## Install the packages

Use Node.js 22.19 or later. The release checks use Node.js 26.10.

Extract the archive, open the extracted directory, and run:

```sh
npm install
```

The local `package.json` installs all six Ark archives together. Ark packages do not require an npm registry release. External dependencies download from the npm registry.

To add Ark to an existing application, copy the `packages` directory into the application. Add the six `file:./packages/...` dependencies from this release's `package.json` to the application's dependencies. Then run `npm install` in that application.

## Import a package

```js
import { createSession, MemoryStorage } from "@ark/durable";
import { BACKGROUND_CONTEXT } from "@ark/core/context";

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

Applications choose the models, tools, extensions, configuration, and user interface. Code Mode is a separate package. External protocol clients are supplied by the application.

## Use native environments

`@ark/environments` uses a packaged daemon for file operations, processes, and terminals. Installed native binaries do not require Rust. The SSH client must be available on the machine that opens the connection.

A local package build contains its host binary. The combined CI archive contains the Linux, macOS, Windows, and Android builds for x64 and arm64. The release workflow runs native integration checks on the six desktop targets. Android jobs compile both targets and configure x64 emulator acceptance on API 24 and 36. Those jobs do not establish execution on arm64 devices. PTYs require a Unix remote system.

## Remove the packages

Run this command in the application that installed Ark:

```sh
npm uninstall @ark/core @ark/ai @ark/codemode @ark/durable @ark/environments @ark/telemetry
```

Application-owned session files and credentials remain in place. The toolkit does not choose their location or remove them.
