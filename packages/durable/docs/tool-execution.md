# Tool execution

An extension registers tool definitions with the Runtime registry. `defineTool()`
infers argument types from a TypeBox parameter schema. Registering a definition
does not execute it. The conversation's agent selects which tools the model and
other tools can call.

## Resolve and execute a call

A model call gets its own `ToolTask`. The task reads the original call from its
assistant entry and checks the current agent's selection. A tool omitted from
the model request cannot run, even if the registry contains it.

For an available tool, the call phase:

1. Runs `prepareArguments()` when supplied and validates the resulting arguments.
2. Runs `beforeTool` hooks in extension order. A hook can replace arguments, block
   the call or sleep at a gate. The first block or sleep stops later gate hooks.
3. Validates the final arguments and saves them with the selected replay policy.
4. Builds the execution environment and calls `execute()`.
5. Applies `afterTool`, validates and bounds the result, then commits it.

Execution waits for the saved intent. Replacing a tool while it executes does not
change that invocation's implementation. A later invocation resolves again.

A returned error result still completes the task. A thrown error fails it and
cancels its owned work. An invalid result that cannot be saved can fault the
task; the generation can still continue with an unavailable-result message.

## Result channels

`output` contains text and image blocks for the model. `structuredOutput` is the
value a program receives when it calls another tool. `details` contains JSON for
the application UI. Diagnostics describe the call and are visible to the model.

A tool with `structuredOutputSchema` returns a matching value, except that an
error result can omit it. A nested caller receives an error diagnostic if that
contract fails. A model call drops the invalid value and reports the failure to
the host.

Without a schema, a nested caller receives the bounded output. One text block
becomes a string, one image remains an image block, no blocks become an empty
string, and several blocks remain a list. An error produced by the Runtime has
diagnostics and no program value. A result hook can turn it into a success; then
a schema-less tool's bounded output supplies the value.

`api.output()` streams into an invocation-owned buffer. `api.retainedOutput()`
reads its current bounded text. The defaults keep the beginning, up to 50 KiB or
2,000 lines. A tool can select tail retention or other limits. Explicit result
text uses the same limits, and image blocks remain in their relative order.
Truncation adds a warning diagnostic. Complete output files belong to the tool
or execution environment.

`api.details()` replaces the current details value. Its Promise waits for a
coalesced progress commit or final settlement. Cancelling that wait does not
remove the update. Ending the invocation rejects work that cannot still commit.
Progress uses deferred persistence and throttles publication. Final settlement
flushes pending details. When the result omits output or details, the retained
stream and latest details supply them.

Diagnostics appear in the order reported through the API, returned by the tool,
then added by the Runtime. The transcript stores their structured list and a
rendered block for the model. Warnings alone do not make a result an error.

## Nested calls and child tasks

`api.executeTool()` runs the same pipeline in an owned child task. Its result
lives in a member of `NestedCallDoc` until the caller ends. It does not create a
transcript entry. The caller decides what to put in its own model output.

A key reattaches to the same call when the tool name and arguments agree.
Changed arguments reject. Default keys follow invocation call order. Explicit
keys cannot be empty, contain a slash, equal `__proto__`, or be positive integer
strings. After a wake, calls and child tasks require explicit keys.

`executeTool(..., { wait: false })` returns a handle immediately. Its `result()`
waits for the child. A caller can park on those child IDs to release its own
invocation. Cancelling a result wait leaves the admitted child running. Before
settling, the caller waits for admissions already started and cancels nested
calls it left running. Parking keeps those children alive.

`api.createTask()` can also take a key. Task keys share the nested-call index, so
a task and a tool cannot reuse the same key. Reusing a task key requires the
same task kind and input.

## Recovery and cleanup

Recovery reruns interrupted execution only when both its saved policy and the
current tool declaration say `safe`. Otherwise it records an interruption using
committed partial output. The default policy is `unsafe`. A completed external
effect can precede its saved result; stable service request keys remain the
tool's responsibility.

The [suspendable tools guide](tool-parking.md) explains saved waits, gate
re-evaluation and `cancel()`. The [scheduling guide](scheduling.md) explains phase
lifetimes. The [file and shell tools guide](tools.md) describes the optional
builtin tool factories.

Tool usage commits with its result. Reporting a child conversation's usage again
would count it twice. Model-call controls can load tools, request a handoff or
end the round. A round ends only when all its results request termination or an
`afterTools` task requests it. Nested-call controls do not alter the outer round.
