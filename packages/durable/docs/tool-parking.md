# Suspendable tools

A tool can return a park instead of a result. The Runtime commits the wait and releases the invocation. A parked call keeps its conversation busy while allowing the host to become inactive.

## Return a wait

Return `{ kind: "sleep", until?, signals?, checkpoint? }` to wait for a deadline, a signal, or whichever arrives first. A sleep requires a valid deadline or a nonempty signal list. Return `{ kind: "wait", on, policy, checkpoint? }` to join tasks the tool call owns. Policies are `failFast`, `allSettled` and `any`.

A park has `kind: "sleep"` or `kind: "wait"`. A normal result has no kind. An unknown park kind is invalid. A park cannot contain result fields, even with an undefined value. Those fields are `output`, `structuredOutput`, `isError`, `details`, `diagnostics`, `usage` and `control`. Invalid parks become error results with an `invalid_park` diagnostic.

After waking, `execute()` runs again with the same arguments. `api.checkpoint` contains the last parked checkpoint. `api.wake` identifies the signal, time or ended tasks that caused the wake. It is undefined on the first invocation.

The live slot exposes `sleeping` or `waiting`. It retains details and diagnostics while clearing transient output. The final result's duration includes time spent parked.

## Deliver a signal

Declare a signal with `defineSignal({ name, version, schema, migrate? })` and put `token.key(key)` in the sleep's signal list. The host delivers a value with `runtime.signal(taskId, token, key, value, context)`.

Delivery validates and copies the value. A delivery before the wait is retained. `api.readSignal(token, key, context)` returns `{ kind: "value", value }`, `{ kind: "expired" }` or `undefined`. A consumed key cannot wake a later wait; use a new key for another external event.

For nested work, `api.executeTool(name, args, context, { key, wait: false })` returns a task handle. Parking on that task releases the caller's invocation. Awaiting the nested result directly keeps the caller running. A stable key reuses the existing child on a later invocation.

## Gate or wrap a tool

A `beforeTool` hook can block execution or return `{ sleep: { until?, signals? } }` while it waits for approval. This gate decision differs from the flat park returned by `execute()`. Waking reruns the call's gates. Registry changes and reopening also reevaluate parked gates, because the selected policy may have changed.

Execution wrappers pass a park through as the exact object returned by their base in that invocation. A copied park, a new park invented by the wrapper, or one saved from an earlier invocation is invalid. Spreading the invocation API preserves the bookkeeping needed by the base. Multiple execution wrappers can compose around the same tool.

## Cancel and recover

`cancel(args, api, context)` cleans up work with a stored park. It receives the parked checkpoint. Cleanup errors are reported while the call still settles. Removing a parked tool prevents another execution or its cleanup; the Runtime reports that unavailable tool and settles the call.

A parked call remains parked after reopening and does not rerun tool code until it wakes. A crash during a running invocation follows the tool's replay policy. An unsafe invocation is interrupted; a safe one can run again. Cleanup can also repeat after interruption, so external cleanup operations must tolerate retries.

The Runtime cannot atomically commit an external service request and a park. A crash after the service accepts work but before the park commits can repeat that request. Use an idempotency key with the service and persist any webhook registration before starting work. The host owns webhook routing, authentication and approval policy.
