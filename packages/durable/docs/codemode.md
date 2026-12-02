# Code Mode

Code Mode lets a model write one JavaScript script that calls several tools. The script runs in a sandbox supplied by the application. Install `createCodemodeExtension()` from `@ark/durable/codemode` in the Runtime registry. The standalone `@ark/codemode` package supplies local and remote sandboxes.

The extension registers the `codemode` tool and a system prompt section. It uses the conversation's callable tools. It does not create an execution environment, connect MCP servers, or choose a model. The application supplies those capabilities separately.

## Configuration

| Option         | Meaning                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------ |
| `sandbox`      | Required sandbox implementing `CodemodeSandboxBase`. The application owns its lifetime.    |
| `inlineBudget` | Estimated token budget for inline tool declarations. Defaults to 3,000.                    |
| `models`       | Enables model catalog, classification and image functions. Defaults to `true`.             |
| `globals`      | Host functions available to scripts. Their answers are journaled. This option is internal. |

The model calls the tool with `{ code: string }`. A leading `// @options: { ... }` line can set `timeout_ms` and `max_output_tokens`. The output token budget defaults to 10,000. A saved deadline includes time spent while the process was stopped.

## Tools and discovery

Scripts call `await tools.<identifier>(arguments)`. Names are converted to JavaScript identifiers. `ALL_TOOLS`, `searchTools()`, `describeTool()` and `describeNamespace()` expose the tool declarations captured when the script started.

A tool with `structuredOutputSchema` returns its structured value. An error result that includes such a value also resolves, so the script must inspect it. A tool without a schema returns its text content, excluding images. Other failed calls reject with the available error text and attach any returned value as `error.structuredOutput`.

If a tool without a schema reports truncated text, Code Mode adds a `nested_output_truncated` warning to its outer result. The script still receives the retained text without warning text added to it. Warnings include a supplied `full_output` notice, name at most the first five affected calls in call order, and count additional calls. Each truncation message and file notice is limited to 2,048 characters. These warnings are restored during replay. A cut preview from a structured tool does not produce this warning because its script value can still be complete.

Extensions can declare a namespace with a name, description and optional instructions. The first selected extension supplying a tool determines its namespace. An extension without a namespace can therefore keep a shared tool ungrouped. Empty namespaces remain visible. Deferred tools are discovered at runtime and stay out of inline prompt declarations.

Ungrouped declarations are placed first. Namespaces then select their shortest remaining declarations in rounds until the budget is exhausted. Namespace instructions are available through discovery. They are not copied into the inline headings.

## Recovery and effects

The run document records the module version, start time, random seed, sandbox fingerprint, deadline, declarations and initial conversation store. Task-scoped run and journal documents retire with the tool task. The conversation store is rewindable and a fork reads its values at the fork entry.

Completed host calls enter the journal before their answers reach the script. Recorded call counts bound which new calls may start. After reopening storage, the application completes setup and resumes the Runtime. Code Mode starts a fresh sandbox run with the saved inputs and replays journaled answers in their original delivery order.

A refused run or journal commit fails the Session. The script cannot use that uncommitted checkpoint to start another call or deliver an answer. A storage failure while reading a nested call during recovery also fails the Session. That interrupted attempt saves no script result or new conversation-store update.

Nested tools reattach through stable call keys. Their own replay policies determine what happens to interrupted work. Code Mode does not make external side effects exactly once. A tool that performs an external write still needs a recovery policy appropriate to that operation.

A host global whose answer was not journaled runs again after recovery. Use idempotent globals, or put durable effects in nested tools with an appropriate replay policy.

A changed module version, sandbox fingerprint, expired deadline, or incompatible replay ends the script with a saved error. Before admitting new work, replay checks the saved call counts and the identities of earlier calls. It does not silently continue a different execution path.

On success, script `store()` updates and the final result commit together. A failed script discards its proposed store updates. Previously completed nested effects remain completed. The final details list nested calls in call order, including errors and calls cancelled when the script ended.

Closing the sandbox while a script runs does not record successful completion or a script failure. Close the Runtime as part of shutdown, then reopen its storage with a new sandbox to recover. A stored final result is returned without running another sandbox.

## Model operations

With `models` enabled, scripts can list public model metadata, classify input, and generate images. Catalog results omit configured headers. Non-enumerable credential header accessors are not evaluated by catalog copying.

Classification and image generation run as nested tools with usage accounting and cancellation. Together they share four concurrent slots per script. Waiting requests are not started after the script has ended. Internal model tools are hidden from ordinary discovery.

Model identity is resolved from the host catalog by provider and ID. Script-supplied URLs or headers do not replace the configured destination. Input shape errors are reported before calling the selected provider. Provider failures remain structured results whose `stopReason` the script must inspect.

Generated image blocks must be shown with `image(block)`. If a successful model operation returned images and the script showed none, the tool result includes a reminder.

## Output files

The result contains a completion or failure header, wall time, script text, console output, returned value and any failure details. Multiple text items have numbered markers. Adjacent text is joined without repeatedly copying a growing string.

Text over the configured budget retains its beginning and end. The complete text is written to `output.txt` when an execution environment is available. The formatter also respects the tool's 4 MiB and 100,000-line limits, independently of the requested token budget.

When an execution environment can save files, images are saved beside their labels. Repeated image data is saved once per result. The run records one output directory before writing files. A recovered execution uses the same directory and fixed filenames. File creation failures appear in the output instead of discarding an otherwise completed script. Temporary output files are separate from the durable database; the application must retain them for as long as it needs those paths.
