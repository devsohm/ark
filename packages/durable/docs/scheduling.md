# Task scheduling and recovery

A Runtime runs the task records saved in its Session. Each record names a task
definition, a definition version and its current state. The registry supplies the
code for that definition. Storage supplies the committed record.

## Start execution

Opening a Runtime recovers its records without starting task phases. Call
`runtime.resume()` after configuring the registry and host adapters. Public
operations that need progress, including submissions, signal delivery,
`waitForTask()` and `waitForIdle()`, also enable scheduling.

`runtime.inspect()` explains why work cannot run. For example, a saved task may
name a definition that is absent from the current registry. Installing a suitable
definition lets the scheduler consider that work again. A read-only Runtime
rejects operations that require scheduling or writes.

## Save progress

A phase reads its checkpoint and uses `runtime.commit()` to save its next state.
A successful commit resolves after the state is durable and published. A phase
must advance, park or end. Returning without doing so faults the task.

Runtime controls expire with their invocation. A document watch that finishes
opening after the invocation ends is stopped, and its pending call rejects.
A read that finds no document returns no watch. Later calls through an ended
runtime are refused before opening another watch.

The scheduler reserves a phase in a commit before invoking its handler. It never
starts a handler from an unpublished reservation. Decisions that depend on a
pending writer wait for that writer's publication. Unrelated commits can share a
storage call while retaining their individual sequence numbers and publication
order.

The task states are:

| State        | What happens next                                                  |
| ------------ | ------------------------------------------------------------------ |
| `pending`    | The scheduler checks the definition, ownership and restart policy. |
| `running`    | A reserved phase can execute.                                      |
| `waiting`    | Named tasks must satisfy the join policy.                          |
| `sleeping`   | A signal or deadline must make the task eligible.                  |
| `completing` | An outcome is held until the required owned work ends.             |
| `terminal`   | The outcome is final and task documents are retired.               |

The [task ownership guide](task-ownership.md) explains parent and child lifetimes,
background tasks and cancellation cascades.

## Wait without keeping a handler alive

A task can commit `waiting` with task IDs and a policy. `allSettled` waits for all
listed tasks. `any` resumes when at least one ends. `failFast` also cancels the
remaining owned members when a member has an unsuccessful outcome. The scheduler
rejects dependency cycles. An empty wait resumes on a later scheduling pass.

A task can commit `sleeping` with an absolute `until`, signal keys, or both. It
must supply at least one of these. Parking releases the current invocation.
Reopening preserves the wait rather than running the handler immediately.

Define a signal with a name, positive version and a TypeBox JSON schema. Deliver
it through `runtime.signal()` or `tx.signal()`. Delivery checks the value and
stores it in the task's memos. It returns `delivered`, `duplicate`, `invalid`,
`closed`, or `not_found`. Delivery can precede the sleep.

A reservation uses the first ready key in the sleep's declared order. It marks
that key consumed. A key serves one wait; another wait needs a new key. If the
deadline arrives first, undelivered keys expire. Read a delivered or expired value
through `runtime.readSignal()`: `{ kind: "value", value }`, `{ kind: "expired" }`,
or `undefined`. These return tags do not change the stored memo format.

`state.wake` records why the task resumed. For an `any` wait, its `ended` list
contains the listed tasks that have ended when the reservation is decided. A
pending write to one of those task records must publish before that decision.
The wake survives a crash and a commit of the same checkpoint. Changing the
checkpoint, parking again or ending clears it.

## Registry changes

An invocation retains its selected registry snapshot for its phase. Replacing an
extension affects later phases without changing the snapshot already in use.

A tool waiting at a `beforeTool` gate reruns that gate after a registry
publication or reopen. If a publication occurs while the scheduler selects a
snapshot, the scheduler still detects it. A sleep committed under that older
snapshot wakes for another gate check. A call parked inside its execution body
does not wake just because the registry changes.

See [suspendable tools](tool-parking.md) for tool checkpoints, wrappers and gate
deadlines.

## Recover and close

Reopening converts interrupted execution into recoverable pending work. The
checkpoint selects where it resumes. A registered migration can convert older
input and checkpoints. Incompatible or missing definitions remain inspectable.

Repeated attempts without progress are bounded by `restartLimit`. Saved sleeps
and joins do not accrue restarts while parked. `abandonOnRestart` requests abort
handling after interruption; tool ownership and checkpoints determine whether a
parked child was actually interrupted.

Closing signals running invocations, drains admitted commits, joins handlers and
saves interrupted checkpoints before closing storage. A handler must observe its
cancellation signal to finish promptly. Closing leaves parked records available
for a later reopen.

Durable recovery does not make an external service call exactly once. A crash can
occur after the service acts and before its receipt commits. Use stable request
keys and a replay policy for such effects.

## Host liveness

`runtime.wake()` reports `active` work and the next deadline in `at`. Reading it
does not start a paused scheduler. Public idle waits include parked work, so
idleness is different from whether the process needs to stay alive.

The host can supply `onWake` to schedule a later process or Durable Object alarm.
Before exiting, it must save that deadline somewhere that outlives the process.
The default Node timer can wake a process that remains running. A timer alone
cannot reopen a process after it exits.
