# Generation and recovery

`GenerationTask` coordinates one model request or tool round at a time. A conversation run can use several generation tasks. `LiveDoc.run` identifies the task that currently owns the run, its input submissions and its tool-round count.

The Runtime installs the task through its built-in registry. Applications submit input through a conversation. They do not need to create generation tasks directly.

## Saved phases

Each phase commits its next checkpoint before the next phase runs. The checkpoint stores the work needed to continue after reopening.

| Phase        | Work                                                                                     | Next step                                                                                                           |
| ------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `prepare`    | Resolve the agent, render prompt sections, select tools and check compaction thresholds. | Wait for blocking compaction, or save a request with its model, thinking level, stream settings and history cutoff. |
| `request`    | Stream the saved request and publish partial output.                                     | Classify the response.                                                                                              |
| `retry`      | Wait for the saved retry deadline.                                                       | Prepare another attempt, or resume polling an existing provider job.                                                |
| `poll`       | Fetch a saved deferred response when due.                                                | Poll later if still pending, or classify the terminal result.                                                       |
| `tools`      | Wait for the tool tasks. Start the next call when execution is sequential.               | Ask `afterTools` hooks when the round finishes.                                                                     |
| `afterTools` | Wait for tasks requested by those hooks.                                                 | Apply tool controls and the inbox boundary, then end or continue the run.                                           |
| `yield`      | Wait for tasks reviewing an appended answer. Input submissions stay open.                | Take the first valid continuation in task creation order, or accept the answer.                                     |
| `finish`     | Ask `afterRun` hooks for tasks after the input submissions have settled.                 | Create their tasks and wait, or end immediately.                                                                    |
| `drain`      | Wait for all after-run tasks to become terminal.                                         | Apply the final inbox boundary and end the run.                                                                     |

Generation version 3 preserves older checkpoint data during migration. A running request uses the model, thinking level, settings and cutoff saved by preparation. A retry prepares again, so changes made during backoff can apply.

## Request hooks

`beforeRequest` hooks can replace the messages for one request. The replacements do not rewrite committed conversation history. `beforeProviderRequest` hooks form a replacement chain over the provider's request body. They run whenever the AI adapter builds a body.

`afterResponse` observes a terminal result before classification. A deferred result that is still pending is not terminal. `onYield` uses the first hook decision: `{ kind: "continue", continue }` supplies more user input, and `{ kind: "tasks", tasks }` requests tasks that review the answer. `afterTools` and `afterRun` return `{ tasks }` without a kind. A review task's own `{ continue }` result also has no kind.

## Partial output

Partials update live documents through throttled, deferred commits. The default partial interval is 100 ms. Text growth and tool-argument changes are recorded incrementally. Only one partial commit is in flight at a time.

Watchers can observe committed in-memory progress before that progress reaches the storage backend. `settings.progress.persistWithinMs` bounds the normal persistence window. A later commit that reads or changes the document can flush it sooner. An orderly close flushes held writes.

The generation stops the throttle and waits for its in-flight commit before classifying the final response. This prevents a late partial from replacing the completed result. See [conversation views](conversation-views.md) for observation and recovery.

## Response decisions

A `stop` or `length` response can become the answer. A `toolUse` response with calls starts a tool round; one without calls is handled as an answer.

A retryable error sleeps until its durable backoff deadline when retries remain. `maxRetries` counts retries after the first attempt. Context overflow is not an ordinary retry: when compaction is enabled and a cut is available, the generation waits for a blocking compaction and prepares again. A second overflow or an overflow without a usable cut fails the run. See [compaction](compaction.md).

A deferred response stores the provider handle and a polling deadline. Later polls fetch that job rather than submitting another request. Repeated pending results always move the next deadline forward. Aborting the run cancels the provider job when its model is still available; a cancellation failure is reported.

An unavailable model ends the run with `no_model`. An empty context, or one already ending in an answer, ends with `nothing_to_answer` before a model request. Other terminal errors end with `model_error`. `settings.afterFailedRun` determines whether queued input stays queued, starts a successor run or is withdrawn.

## Tools and hook tasks

Each model-issued tool call gets an owned tool task. A call to a tool absent from that request's declarations receives `tool_unavailable`, even if the registry contains the name. The round runs sequentially when the settings or an offered tool require it; otherwise calls can run in parallel. Result entries and controls retain call order.

Tool controls can expose deferred tools, hand off through a context reset or request termination. The last handoff in call order wins. A round ends when every call asks to terminate, or when an `afterTools` task asks to terminate. Termination takes precedence over the turn limit.

`afterTools`, `onYield` and `afterRun` can request installed tasks through `hookTask()`. The generation validates their JSON input, initial checkpoint and installed task definition before creating them. A rejected request is reported against its extension and does not discard the other valid requests. Built-in tasks cannot be requested this way.

An `afterTools` task may return `null`, `{}` or `{ terminate: true }`. Other completed result shapes are reported and ignored. An `onYield` task can return a valid user-input continuation. A queued user input or reset takes precedence over that continuation.

Answer review and after-run work have different timing. During `yield`, inputs remain open until reviewers decide. During `finish` and `drain`, inputs are already done, while the conversation stays busy until its after-run tasks finish. All these tasks are children of the generation, so cancellation and idle waits include them.

## Reopening after interruption

`Runtime.open()` restores saved tasks with scheduling paused. Finish application setup and call `runtime.resume()` to run them.

An orderly close preserves request checkpoints for resending and flushes partial progress. A process crash leaves an in-flight request marked as interrupted. Reopening charges that attempt to the retry policy. A committed partial becomes an aborted assistant entry before the next attempt. A poll interrupted during its fetch retries the same saved provider job.

A saved pending request or poll with a `restarts` field follows the interruption path, including when that saved field is zero. Custom storage and migrations must preserve the distinction between an absent marker and a present marker.

Waiting and sleeping tasks do not hold an invocation and do not accrue crash restarts. A task that repeatedly crashes without making checkpoint progress reaches `settings.restartLimit`. Generation then ends visibly instead of looping forever. If the run already has an answer in `finish`, `drain` or `yield`, that answer remains done and queued input stays queued. Otherwise the run ends with `restart_limit`.

Durable checkpoints protect saved state. They do not make external side effects exactly once. Tools must declare a suitable replay policy; use [tool parking](tool-parking.md) for operations that wait across invocations.
