# Conversation views

A conversation has two history readers. `conversation.context(context)` returns the messages for a model request. It applies head markers and edits, orders tool results and omits failed or aborted assistant attempts. `conversation.entries(query, limit, cursor, context)` returns stored history, including entries outside that model context.

`conversation.watch(context, window)` gives a UI a bounded window of stored entries and the conversation's built-in documents. `runtime.observeConversation(id, observer, context, window)` observes the same data synchronously. Both return the first value when they attach. They receive later committed changes without a gap between the first read and attachment.

## Window bounds

Each observer has its own window. `min` defaults to 50 and `max` defaults to twice `min`. Both must be safe integers, with `min` at least one and `max` at least `min`.

The initial window contains the newest `min` entries. With `from`, it contains entries at or after that ID when they fit within `max`. Otherwise it falls back to the newest `min`. `before` identifies the stored entry immediately before the window and is absent at the start of history.

`from` selects only the first value. Every later entry is appended. When the window exceeds `max`, it drops its oldest entries in one operation until `min` remain. IDs can have holes. An ID difference does not count entries.

## Committed revisions

The view contains `conversation`, `entries` and `docs`. The document keys are `ark.agent`, `ark.live`, `ark.inbox`, `ark.provider` and `ark.usage`. Other application documents need their own observations.

One publication delivers document changes and appended entries together. Applying a frame's operations to the previous value reconstructs the next value. Unchanged parts retain their identity. A view shows committed deferred document updates before those updates reach storage. Watching does not make them more durable.

A watch folds queued operations when its consumer is slow and can replace its pending history with the latest complete value. Stop a watch with `await watch.stop()`. Detach a synchronous observation with `observation.detach()`. Session close ends both. A listener failure ends only that watch.

## Live run state

`docs["ark.live"]` shows the current run, generation attempt, tool slots, nested calls, compactions and latest failure. It is a conversation document with `latest` history and an empty initial value on a fork. Version 3 also upgrades earlier compaction trigger names and supplies a missing run turn count.

`run` remains present while the conversation is busy, including while an answer waits for `afterRun` tasks. A pending `onYield` decision keeps its saved answer and open inputs together. Ending that run without another continuation preserves the answer. An unanswered run records its reason and input IDs in `runFailure`.

Running tool output, details and diagnostics are temporary presentation fields. A terminal result moves them into the durable result and clears the slot. A faulted tool's slot becomes done without a result entry; model context derives the missing error result. Nested results live in the caller's task documents, while the slot holds only a short summary. A parked slot holds no output.

Progress can be visible in memory before its deferred storage write completes. A later commit that reads or writes the live document flushes the required progress, and `settings.progress.persistWithinMs` bounds its normal deferred delay. A crash can lose a deferred update that has not reached storage. A clean close flushes pending writes and stops running phases for later recovery.

Storage writes a full live-document base whenever no generation and no tool or nested slot is running. Pending, parked and done slots permit a base. This bounds the replay chain to an in-flight generation or overlapping tool round without forcing a large checkpoint during every streaming update.

After a crash, reopening restores work with scheduling paused. Call `runtime.resume()` after registering definitions and configuring the host. Interrupted provider requests consume retry attempts. Repeatedly interrupted tasks are bounded by `settings.restartLimit`; the built-in task decides how to settle its run, tool result or compaction. Recovery preserves a committed partial as an aborted assistant entry when it can safely do so. A clean close does not count as an interrupted attempt.

## Client history

`ConversationTranscript` keeps entries after they leave the live window. Construct it with a loader that calls `conversation.entries(query, limit, undefined, context)`, then call `merge(view)` for each received view.

The returned `items` contain entries, an `earlier` marker when older history remains, and gap markers for missed intervals. Call `loadEarlier(context)` to load an earlier page. Call `fillGap(gap, context)` to load the next page of a gap. `pageSize` defaults to 50 and must be a positive safe integer.

Concurrent requests for the same page share a promise. A failed load can be retried. A gap descriptor from an earlier revision continues loading the gap it became. A page without a next cursor, or an empty page, ends that range.

After reconnecting, use `transcript.resume` as the next watch's window options. A short interruption continues history directly. A longer one leaves a gap to load. `merge` retains its `items` array when it reuses every item. Recomputing a gap can replace that item even when its bounds stay equal. This creates a fresh array and transcript view. Preserving the scroll position when earlier entries arrive belongs to the UI.

## Task graph

`runtime.watchTaskGraph(context)` and `runtime.observeTaskGraph(observer, context)` show the Session's live tasks. A node includes its status, phase, owner, owned conversation IDs, join dependencies and sleep conditions. It omits task inputs, checkpoint data, results and memos. Terminal tasks leave the graph.

The graph reports a blocked reason when a task's definition is missing, too old or failed migration. Registry changes can update that reason without writing another task record. Reading or watching the graph does not start scheduling. Recovered running tasks appear as pending until the scheduler reserves them again.

Task and conversation views advance at the publication of their shared commit. A graph change carries operations that reconstruct the new value. A commit that changes no node creates no graph revision. Detach or stop observations when their UI closes.
