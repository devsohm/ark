# Conversation compaction

Compaction replaces an older part of the model context with a summary. It preserves raw entries in storage. The summary is a new `ark.compaction` entry whose `head` identifies the first retained entry. History readers can still inspect everything before that point.

## Start compaction

`conversation.compact(instructions, context)` returns a task ID and starts scheduling. Use `runtime.waitForTask(id, context)` to wait for the summary task. A successful manual task returns a `submissionId`. Read that submission to determine whether its summary was placed, remains queued, or became stale.

Manual compaction can run beside a conversation's model request. Its summary queues while the conversation is busy. Automatic background compaction works the same way. A blocking threshold or overflow compaction belongs to the generation task, which waits while its summary is appended directly.

## Select and summarize history

`keepRecentTokens` controls the recent history to retain. Selection keeps assistant calls with their results. It does not cut at a system message, tool result, display-only entry or a user input whose preceding call still has a result after it. If no older model content can be removed, the task completes without a summary.

`beforeCompact` hooks receive the selected entries, messages and optional instructions. The first decision wins. Return `{ kind: "decline" }` to skip compaction or `{ kind: "summary", summary }` to supply a summary. Both paths avoid a summarization request and add no model usage.

Without a hook decision, selection records the model, thinking level, stream options, history tail and cut before making a request. The summarizer reads that committed history range. It receives plain user text, assistant text, tool calls and bounded tool results. System messages, images and thinking are omitted. The request disables caching and deferred responses and sends no tools.

The prompt asks for a continuation note with Goal, Constraints & Preferences, Progress, Key Decisions, Next Steps, and Critical Context sections. Progress contains Done, In Progress, and Blocked subsections. Completed and ongoing work use checkboxes. Decisions use bold labels with reasons, and next steps use a numbered list. The note carries forward an earlier summary and preserves exact file paths, function names, and error messages. Requests in the supplied history are material to summarize, not instructions to execute.

Only a clean stop containing nonempty text and no tool call produces a summary. Retryable errors follow the retry settings. Retries keep the selected request. Each answered attempt records its usage in the same commit that classifies the response. An interrupted attempt with no committed response adds no usage.

The runtime checks the response status and content. It does not enforce the requested headings or assess summary quality.

## Configure policy

Settings include `enabled`, `reserveTokens`, `keepRecentTokens`, `backgroundTokens` and `modelOverrides`. Resolve each field from the conversation's model override, the runtime's model override, the conversation's general setting, then the runtime's general setting.

The conversation's general `enabled: false` overrides the runtime's model setting. An explicit conversation model override can enable compaction again for that model. Conversation token budgets must be nonnegative safe integers. `conversation.configure({ compaction: null }, context)` clears the conversation override.

## Recovery and cancellation

Reopening restores selection, summarization or retry from the saved checkpoint. A completed summary is not produced again. An interrupted request can be sent again. This does not guarantee a provider charges only once for requests interrupted by a process failure.

`conversation.abort(context)` cancels manual compaction. Background compaction requires `runtime.abortTask(id, context)` or `conversation.abort(context, { background: true })`. Blocking compaction is cancelled with its generation. A summary already queued for placement is a submission and can be cancelled through that submission.

A reset or a later context cut can make a queued summary stale. A stale summary does not replace newer context, but its completed model attempt still counts toward usage. Failed compaction removes its live task status and records `LiveDoc.compactionFailure`. A later successful summary clears that failure.
