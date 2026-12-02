# Task ownership

Ownership determines what a task must finish and what an abort reaches. It is separate from conversation history. Forking history does not establish an owner relationship.

Every task belongs to a conversation or another task. A child task stays in its owner's conversation. An owned conversation creates a new conversation scope below a task. Owner edges are immutable and persist after the owner finishes.

## Finish or abort a subtree

A task cannot finish while its ordinary owned work remains live. A terminal outcome is first stored as `completing`; it becomes `terminal` after that work drains. The held outcome is final. A completed outcome waits for normal completion. Failed, faulted, orphaned and aborted outcomes cause cancellation of ordinary owned work.

Task documents retire with the final terminal transition. Other writes in a task's finishing commit can already be observable while it is `completing`. Waiters still treat that task as live.

An abort mark commits before active invocation signals fire. Descendants drain before the parent's abort handler runs. New owned work requires a live owner that is neither finishing nor abort-marked. Code cannot create children to compensate during that parent's abort handler.

## Respect background boundaries

A conversation-owned task can be background. Child tasks owned directly by another task cannot. Ordinary idle checks, automatic joins and cancellation from above skip a background task and its subtree.

Directly aborting a background task includes that task and its foreground-owned subtree. Nested background tasks remain boundaries. `conversation.abort(context, { background: true })` crosses background boundaries for work present when the operation is admitted. It does not automatically include background work created afterward.

`waitForTask(id, context)` always waits for that task, including a background task. Conversation and Runtime idle waits follow ordinary ownership traversal rather than counting every task globally.

## Reuse an owned conversation

An owned conversation remains available after its owner becomes terminal. New work in it runs normally. A terminal owner does not keep applying its old cancellation intent. Traversal from above can still reach that later work through the saved owner edges.

An invocation-bound conversation or submission handle expires when its invocation ends. Its durable records remain. Obtain another handle from the Runtime for later operations.

## Recover after interruption

Closing stops active invocations while preserving recoverable work. Reopening loads stored owner chains, restores held outcomes and derives any cancellation marks that were not committed before interruption. Definitions and host dependencies must be ready before scheduling resumes.

The runtime keeps temporarily loaded ancestors until the Session operation finishes. A commit may create work below an ended ancestor that would otherwise appear unused during cleanup. Indexed live descendants let joins and idle checks avoid walking every historical task.

External effects still require their own idempotency or recovery policy. Persisting an owner tree cannot atomically record an external service's side effect.
