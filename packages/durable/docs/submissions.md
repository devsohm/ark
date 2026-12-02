# Submissions and queued work

A submission identifies work admitted to one conversation. Its record survives reopening. The JavaScript handle does not; obtain another with `runtime.submission(id, context)`.

## Submit input or an entry

An input supplies a user message. Idle input starts a run. Busy input queues as a follow-up by default. `whenBusy: "steer"` queues it for the next tool boundary; `whenBusy: "reject"` refuses it. `whenIdle: "reject"` refuses idle admission, including when an earlier failed run left queued work.

Use `entry: { kind, data? }` to store input under an application entry kind. The kind must be nonempty and cannot start with `ark.`. Only `kind` and `data` are taken from that object. The Runtime builds the user model message from the input content and its own clock. Queued content and metadata are copied when admitted.

A write supplies an entry without requesting an answer. A write without `model`, `head` or `edits` is display-only and normally settles immediately, including during a run. It queues behind an existing queued reset so that it lands in the new context. Other writes queue while busy.

`requestId` deduplicates before busy checks within one conversation. Reusing a request ID for a different submission type fails. Reusing it for the same type returns the existing submission, including after reopening.

`conversation.admit(tx, draft)` admits within the caller's transaction and returns the submission ID. Admission must precede every table write, including another admission. A foreign transaction fails. A callback or storage failure leaves no admitted submission unless that logical commit was confirmed durable. A task or tool uses the same method on its invocation-bound conversation handle.

## Place queued work

The inbox stores items in ID order. A boundary selects every write, then the first steer or all steers according to `steeringMode`. A final boundary also selects follow-ups according to `followUpMode`. The default for each mode is `one-at-a-time`.

Selected writes land before selected inputs; each group keeps its ID order. A reset selected after tools also enables final-boundary selection, so follow-ups run in the new context. Items retained in the inbox keep their order.

A write whose numeric head precedes the active context start settles `unanswered` with reason `stale`. A reset placed earlier in that boundary can make a queued summary stale. Inputs are placed after those writes and are not discarded by head staleness.

## Wait or cancel

Input moves from `queued` to `placed`, then `done` or `unanswered`. A placed input has an entry. `done` records the answer. A write settles when placed or rejected as stale. `wait(context)` waits for a terminal record. Submitting or waiting enables scheduling.

Cancelling a wait stops that wait; it does not withdraw the input. `submission.abort(context)` withdraws queued work, reports `already_placed` for placed input, and reports `settled` for terminal work. Conversation abort withdraws queued inputs while retaining queued writes. Closing rejects pending waits.

Set `onAbort: "keep"` on an input that should remain queued through a conversation abort or abort cascade. Its stored inbox item keeps that marker through reopening. The next input or continuation places it under the normal queue settings. This suits messages another agent cannot take back. The default is `"withdraw"`. Explicit `submission.abort(context)` still withdraws a kept input. `afterFailedRun: "withdraw"` also withdraws it; the failed-run policy is independent.

`notify: { taskId, key }` delivers `SubmissionSettled` in the settlement commit. Multiple notifications to the same signal key keep the first delivered value. A missing or closed recipient does not prevent settlement.

## Continue after failure or restart

`afterFailedRun` controls queued inputs after a model run fails. `keep` leaves them queued. `continue` places eligible work and starts the next run. `withdraw` settles queued inputs with reason `run_failed` while retaining queued writes. A run-task abort leaves its inbox alone.

A `continue` submission is accepted only while idle. It adds no user message, places eligible queued work, and starts a run from committed context. A context with nothing to answer settles `unanswered` with `nothing_to_answer`.

Reopening restores tasks without running them immediately. After installing definitions and other host dependencies, call `runtime.resume()`, or submit or wait through an operation that requests progress. Recovery can repeat an external effect whose completion was not committed. Use stable request keys for effects that support deduplication.
