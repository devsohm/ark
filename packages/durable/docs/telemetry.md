# Runtime telemetry

`RuntimeOptions.telemetry` accepts a host-owned `TelemetryContext`. Starting spans is its required capability. Propagation and metrics are optional. Omitting the adapter uses no-op telemetry.

The Runtime retains the adapter. An operation's `Context.telemetry` carries its current span. Reopening restores saved trace carriers, not the adapter or exporter; the host supplies those again.

## Spans and propagation

`ark.durable.submit` measures public admission. Input and continue submissions start root traces linked to their caller. A write submission is a child of its caller. A repeated request ID keeps the original submission and its saved carrier.

For `submit(draft, context)`, the span stays open through storage publication. For `admit(tx, draft)`, it covers admission inside the caller's transaction. That span's result is provisional until the enclosing commit succeeds. Its entry and settlement events belong to the commit's context. Internal admissions, such as compaction writes, emit phase events without starting another submit span.

`ark.durable.phase` measures a run or abort phase and its decision commit. It excludes the subsequent durable wait or restart delay. Its metadata identifies the task, phase, invocation kind, attempt, resumed state and outcome. Tool phases also identify the tool and call.

Tasks inherit their creator's trace unless given an explicit carrier or `trace: "root"`. A run combining queued inputs uses the first input's trace and links the others. Steering links admission to the running trace. The first invocation after reopening reports `resumed: true`.

## Events and metrics

| Name                     | Meaning                                           |
| ------------------------ | ------------------------------------------------- |
| `ark.durable.entry`      | An entry was committed.                           |
| `ark.durable.submission` | A submission settled.                             |
| `ark.durable.checkpoint` | A running invocation committed a different phase. |
| `ark.durable.replay`     | A nested call used its saved result.              |
| `ark.durable.report`     | The runtime raised a fixed report category.       |

Entry and settlement events appear after storage confirms the commit. A callback rollback emits neither event. A telemetry adapter failure does not undo a successful commit or prevent publication to other observers.

`ark.durable.reports` counts reports by category. `ark.durable.phase.duration` records milliseconds by task name, phase and outcome. `ark.durable.tasks.active` tracks live tasks by task name. Closing releases those active counts. Metrics omit record IDs.

## Recorded content and failures

Span attributes and events contain IDs and control metadata. They exclude messages, tool arguments, tool output and application entry data. The records identified by those IDs remain available through the normal transcript and storage APIs.

Failed, faulted and orphaned phase outcomes set an error status with a fixed category and a diagnostic capped at 500 characters. That diagnostic can contain caller content. Exception names and other error details are omitted. Aborted phases keep `ok` status.

Reports record category, optional fixed reason, extension and task ID. They omit the error payload. Reports without a current span do not create a new root span. The host's `onReport` callback still receives the runtime report.

The host controls export destinations, adapter lifetime and transport limits for opaque trace carriers. `DURABLE_TELEMETRY_SCHEMA` exposes the declared span, event and metric vocabulary.
