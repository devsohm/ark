# File and shell tools

`createCodingTools()` creates an extension containing `read`, `write`, `edit`, and `bash`. The host installs that extension in its registry. Each factory is also exported separately from `@ark/durable/tools`. Creating a tool does not install it.

Tools use the current invocation's `api.env`. The host supplies that environment through `RuntimeOptions.env`. An invocation without an environment fails with an ordinary tool error.

## Read

`createReadTool(options?)` accepts these arguments:

| Argument | Meaning                                                                          |
| -------- | -------------------------------------------------------------------------------- |
| `path`   | Required file path, relative to the environment's working directory or absolute. |
| `offset` | First line, starting at one. The default is the beginning of the file.           |
| `limit`  | Maximum selected lines. An absent limit selects the remaining file.              |

The tool reads text through a positional binary reader. It scans line positions and reads a bounded prefix of the selected range. Text decoding handles UTF-8 characters split across reads and removes the file's leading byte-order mark. Line selection uses JavaScript slice index conversion.

Text output is limited to 2,000 lines or 50 KiB. A single oversized line returns its prefix, cut on a UTF-8 character boundary. Diagnostics report truncation and the next offset. An offset past the end of the file fails. A zero limit returns empty text.

The tool checks file metadata before and after reading. A growing text log can return its scanned prefix. Other changes cause one retry, followed by an error if the file changes again. The reader closes after success or failure.

For text, `structuredOutput` is the returned text. For a recognized image, it is an image block containing `type`, `data`, and `mimeType`. Diagnostics remain separate from the file content.

`options.images` supplies an `ImageProcessor`. Without one, supported PNG, JPEG, GIF, and WebP files pass through when their dimensions and encoded size fit the selected model's limits. BMP files require conversion. The default limits are 2,000 pixels on each side and 4.5 MiB of base64 data. Each model limit overrides its corresponding default.

An image read retains its image block when the selected model accepts only text. `details.imageUnsupportedByModel` records that model's ID for a UI. AI decides how to represent the saved image in each later provider request.

## Write

`createWriteTool()` accepts required string fields `path` and `content`. It creates the file and its parent directories, or replaces the existing contents. Success returns a text acknowledgment.

## Edit

`createEditTool()` accepts a required `path` and an `edits` array. Each edit has string fields `oldText` and `newText`.

Every replacement matches against the original file. Target text must be nonempty, unique, and disjoint from every other replacement. Replacements cannot depend on earlier replacements in the same call. An empty edit list, missing target, ambiguous target, overlap, or unchanged result fails before writing.

The tool first tries exact text. Fuzzy matching normalizes typography and trailing spaces when needed. It rewrites the touched lines while retaining unrelated typography and trailing spaces. A leading byte-order mark survives. Newlines normalize internally, then become CRLF when the first LF followed a CR, or LF otherwise.

Argument preparation also accepts a single edit object, a JSON string containing an edit or edit array, and the legacy top-level `oldText` and `newText` pair. Preparation copies the arguments. It does not change the caller's input object.

Success returns an acknowledgment and `details` containing a numbered `diff`, a unified `patch`, and an optional `firstChangedLine`.

## Mutation ordering

Edits and writes share a queue keyed by the environment's filesystem ID and canonical path. Separate environment objects with the same ID therefore serialize changes to the same file. A missing file uses its canonical parent so a symlinked directory does not create a second queue.

The queue waits for an admitted mutation to settle even when its context is cancelled. Other files and different filesystem IDs proceed independently. The queue coordinates calls in this process. It does not lock shell commands or other processes.

## Shell execution

`createBashTool(options?)` accepts a required `command` string and an optional `timeout` in seconds. An absent timeout has no tool-level deadline. A supplied timeout must be positive and finite, up to 2,147,483.647 seconds.

`options.commandPrefix` adds lines before the command. `options.prepare` receives a mutable execution object containing `command`, `cwd`, `env`, and `inheritEnv`, plus the invocation API and context. The hook can change that execution before it starts.

Shell output streams through `api.output()`. The Runtime retains its bounded tail. The environment spills complete raw output after the default byte or line limit is exceeded. A diagnostic reports the spill path.

The structured result contains retained `output`, `truncated`, `exitCode`, and an optional `fullOutputPath`. A nonzero exit returns an error result with an `exit_code` diagnostic. A timeout or execution failure throws. The Runtime can still retain output and diagnostics collected before that failure.

On Windows, Git Bash, MSYS2 and Cygwin Bash receive string commands through an internal environment variable to avoid command-line truncation. The runner unsets that variable before evaluating the command. Legacy WSL Bash receives commands on stdin; WindowsApps launchers and other custom shells retain argument-based transport. Direct argv execution does not use this shell transport.

`createPowerShellTool(options?)` provides the same execution controls through a separate `powershell` tool. It tries `pwsh`, then `powershell`, unless `options.programs` specifies another list. Only a program start failure advances to the next program. The default coding-tools extension does not include this tool.

## Images before storage

The image-fitting helpers and `createFitImagesExtension()` are documented in the [specification](spec.md#images-before-storage). They prepare images before storage. Installing file tools alone does not install that hook or fit user attachments.
