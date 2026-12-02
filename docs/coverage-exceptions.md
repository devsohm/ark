# Reviewed coverage exceptions

The full coverage gate reports raw and adjusted coverage separately. Only the
counters listed in `scripts/coverage-proofs.mjs` can be excluded. Their source
and dependency hashes, exact counter locations and proof conditions must agree.
An executed excluded counter fails the gate. Raw coverage is never rewritten.

There are 110 proof records for 181 counters in the current six-package toolkit.
These are counter exclusions, not passing tests or unimplemented features.
The [testing guide](testing.md) describes the measured code and platform limits.

## transcript-covered-gap-split-boundary

Source: [packages/durable/src/conversations/transcript.ts](../packages/durable/src/conversations/transcript.ts).

Counters: branches at 130:19, arm 1.

The split operates on stable conversation snapshots and pages honoring their entry query. A nonempty merge contributes an entry strictly after its before boundary. A nonempty earlier page either uses minus infinity as its lower bound or uses its first entry minus one. A nonempty gap page contains an entry strictly after the captured gap's lower bound. In all three cases that entry is added to, or already retained in, the private row collection; rows are never removed. Therefore find(row.id > after) succeeds. Empty merges have through equal to after, so they cannot enter the split. Empty earlier pages use minus infinity, which cannot exceed a finite gap boundary. The remaining case is an empty response for a captured gap (A, B). Suppose no retained row exceeds A: by monotonic row retention, none has done so since that request began. At capture, no other gap's integer interior crosses A beyond the last retained row. Later coverage only shrinks existing gaps or creates gaps outside previous bounds. A prepended gap ends at a retained row (at most A), or at the previous lower bound plus one (at most A plus one); an appended gap starts at the previous upper bound (at least A). None can introduce a gap with lower < A and upper > A + 1. But precisely those inequalities are necessary to enter the split with after A. Thus that empty response cannot reach this fallback either, including when requests finish out of order. Only the nullish fallback branch at this split is excluded. Empty windows, sparse IDs, actual gap splitting, failed loads, paging, overlapping requests and delayed responses remain measured. The complete accumulator, view producer and entry/page types are hash-bound. The proof requires ordinary stable records, finite ordered entry IDs and query-respecting loader results; changing getters, mutation of previously supplied records, replaced collection methods and out-of-range adapter results are outside its scope. Bounded search is supporting evidence, not the proof.

Bound dependencies: [packages/durable/src/conversations/views.ts](../packages/durable/src/conversations/views.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts).

## shell-private-serialized-write-admission

Source: [packages/durable/src/environments/node-shell.ts](../packages/durable/src/environments/node-shell.ts).

Counters: statements at 257:44; branches at 257:3, arm 0.

The lexical write helper has only two callers, both inside retain. One follows an explicit spill-defined test; the other follows successful creation and assignment of the native WriteStream before iterating the accumulated prefix. No code resets spill. Thus stream is defined at every write entry. retain is serialized by one promise queue and rejects known output errors before reaching either caller. Native createWriteStream receives no custom fs implementation, and the stream does not escape. An open or write error rejects the awaited write callback, so that retain exits before another prefix write. Its queue catch records outputError, and the next retain returns at its own error guard. File-close errors occur only after finish has awaited the complete retention queue. There is no remaining native error source that can set outputError between two successful writes in one retain. Only this helper's early return and its true if arm are excluded. Native open failures, callback failures, device-write failures, partial saved output, subsequent-command usability, cancellation, thresholds and close errors stay measured. The complete shell module and Node environment bind creation, stream ownership, both callers, the queue and finalization. This proof assumes standard Node filesystem streams and built-ins. Replacing stream methods, injecting unrelated error events or replacing the node:fs module is outside the exclusion argument; boundary fault-injection tests remain separate evidence.

Bound dependencies: [packages/durable/src/environments/node.ts](../packages/durable/src/environments/node.ts).

## tool-private-park-cancellation-mark

Source: [packages/durable/src/agents/tool-execution.ts](../packages/durable/src/agents/tool-execution.ts).

Counters: branches at 779:2, arm 1.

storePark reaches its cleanup read only after the invocation signal or the runtime close signal is aborted. The scheduler has three native controller-abort sites. Shutdown join runs after session.close synchronously marks the session closing, so its cleanup getTask read is rejected by readOnLine.assertUsable before this condition. Invocation end sets run.ended before aborting its controller, so #read rejects before this condition. The remaining abort site follows publication of the task's durable abortRequested mark; public task transactions cannot clear that mark or remove a live task, and all subsequent native task-state writes preserve it. Thus if the cleanup read actually returns, its current task has abortRequested true. Only the false arm of this condition is excluded; normal cancellation, external-job cleanup, refused park writes and close/recovery behavior remain measured. The whole tool, scheduler, session, transaction, public types and runtime modules bind every signal producer, read gate and task-record writer. Direct internal setTask calls, forged runtimes, external writes that violate the storage's single-writer contract and replaced signal implementations are outside this proof.

Bound dependencies: [packages/durable/src/tasks/scheduler.ts](../packages/durable/src/tasks/scheduler.ts), [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts), [packages/durable/src/runtime-types.ts](../packages/durable/src/runtime-types.ts), [packages/durable/src/runtime.ts](../packages/durable/src/runtime.ts).

## scheduler-private-drain-exit

Source: [packages/durable/src/tasks/scheduler.ts](../packages/durable/src/tasks/scheduler.ts).

Counters: statements at 993:55; branches at 993:3, arm 0.

The private drain loop tests dirty && enabled && !closing on every iteration. Normal exit means that conjunction is false. Its synchronous finally block changes only draining before testing the identical conjunction; there is no await or application callback between those two tests. The other exit is the catch path. It calls the native SessionImpl.fail, which records failure and synchronously calls close; close synchronously notifies the scheduler's installed close listener, whose #seal sets closing true. An already failed session was closed in that earlier fail call. Line.fail only writes private bookkeeping and has no callback. Application report and registry-unsubscribe callbacks run after closing has been set. RuntimeImpl does not override fail or close. Thus neither supported exit can reach the final kick statement. Only that final true arm and statement are excluded. Concurrent wakeups during reserve, pause/resume, storage failures, publication failures and shutdown remain measured. Complete scheduler, session, line and runtime hashes bind the loop and failure-close path; replacing the internal session implementation is outside this proof.

Bound dependencies: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/session/mutation-queue.ts](../packages/durable/src/session/mutation-queue.ts), [packages/durable/src/runtime.ts](../packages/durable/src/runtime.ts).

## shell-native-nonempty-output

Source: [packages/durable/src/environments/node-shell.ts](../packages/durable/src/environments/node-shell.ts).

Counters: branches at 266:3, arm 1.

retain is private and receives only Buffer chunks from the native child's non-object-mode stdout/stderr data events. The implementation does not set an encoding, replace those streams or call receive with a synthetic chunk. Native Readable streams do not deliver a zero-byte buffer as consumable data; pushing an empty buffer adds nothing to the readable queue (https://nodejs.org/api/stream.html#readablepush). The read check in this proof verifies that empty pushes add no data while a following nonempty buffer remains readable. Consequently the false arm of chunk.length in retain cannot execute through the native producer. Only that arm is excluded. Empty process output, newline accounting, split output, spill writes and native process failure remain measured. The whole shell module binds both data listeners and every receive/retain call. Fabricated data events, object-mode streams and a patched child_process implementation are outside this proof.

## shell-native-exit-outcome

Source: [packages/durable/src/environments/node-shell.ts](../packages/durable/src/environments/node-shell.ts).

Counters: branches at 366:23, arm 1.

Node ChildProcess exit events always provide a non-null exit code or a non-null signal. The shell exit listener uses the code directly when it is non-null; otherwise the signal is necessarily present. Failed spawning is handled by the separate error listener, not a fabricated exit event with two null fields. Only the zero-code fallback for an exit with neither value is excluded. Successful exit codes, signal termination, spawn errors, output draining, timeout and cancellation remain measured. This binds the complete native shell implementation and assumes Node's documented ChildProcess event contract (https://nodejs.org/api/child_process.html#event-exit). Fabricated events and a replaced child_process implementation are outside the proof.

## shell-native-locator-pid

Source: [packages/durable/src/environments/node-shell.ts](../packages/durable/src/environments/node-shell.ts).

Counters: branches at 86:3, arm 1.

The five-second shell-locator timeout can run only for a successfully spawned locator with a numeric PID. Native spawn assigns the PID before returning on success. When spawning fails without a PID, Node queues its error notification for the next-tick queue, and this listener clears the timeout. The next-tick queue drains before timers, including when synchronous work delays the event loop. ChildProcess does not clear a successful PID on exit; the close listener also clears this timeout. Thus the undefined-PID arm of this locator timer cannot execute under native spawn/timer semantics. Only that arm is excluded, not the public terminate helper's missing-PID protection. Failed spawns, a hanging locator, normal locator exit and timeout termination remain measured. The complete shell module binds timer creation and both cancellation handlers. Replaced timers, fabricated process events and a patched child_process implementation are outside this proof.

## scheduler-private-sleeping-membership

Source: [packages/durable/src/tasks/scheduler.ts](../packages/durable/src/tasks/scheduler.ts).

Counters: branches at 387:4, arm 1.

The private sleeping Set starts empty. Its only insertion is #track after OwnershipTree.track has installed that same nonterminal sleeping task in the live Map. Tracking a terminal task removes it from both; tracking another nonterminal status removes the sleeping entry. OwnershipTree removes live records only in track for terminal records. Its pruning affects ancestry metadata, not nonterminal live records. The registry publication callback reads this Set synchronously; no application callback runs between the terminal live deletion and the matching sleeping deletion, or between insertion and the completed tracking step. Consequently every iterated sleeping ID has a live record, and only the missing-task guard arm is excluded. Sleep, wake, registry changes, terminal publication and restart remain measured. Both complete modules bind all membership mutations and tree coordination. Direct use or mutation of internal maps and replacement of native Map or Set operations are outside this proof.

Bound dependencies: [packages/durable/src/tasks/ownership.ts](../packages/durable/src/tasks/ownership.ts).

## scheduler-private-current-invocation-end

Source: [packages/durable/src/tasks/scheduler.ts](../packages/durable/src/tasks/scheduler.ts).

Counters: branches at 1416:2, arm 1.

An invocation enters the private runs Map when reserved. Reservations skip IDs already in that Map. If reservation fails, its newly created, not-yet-started invocations are removed and finished without ever being passed to #start or #end. For started invocations the only removal is #end itself, which first returns for an already ended invocation and then sets ended before deleting the Map entry. No application callback or await occurs between that ended check, assignment and Map identity check. A second #end therefore returns at its first guard; a first #end always owns its current Map entry. Only the unequal-identity arm is excluded. Failed reservations, concurrent task commits, abort, phase handover, shutdown and duplicate completion remain measured. The whole scheduler hash binds every runs Map write and every #end caller. Fabricated invocations, direct private calls and replaced native Map operations are outside this proof.

## applier-private-validated-key-columns

Source: [packages/core/src/store/applier.ts](../packages/core/src/store/applier.ts).

Counters: branches at 215:30, arm 0.

A stored table key is validated as distinct, nonoptional str or int columns before the table write is admitted. Native declaration construction applies the same column restrictions. Later rename edits preserve each column type and rename the corresponding key; drop edits reject key columns; add edits cannot replace existing names; json edits require an already-json column and cannot turn a key into JSON. Catalog reads restore those admitted definitions. Thus keyValues cannot see a JSON key column through a conforming Store. Only that ternary arm is excluded. Missing or invalid supplied key values, invalid table declarations, JSON non-key columns, renames, migration and replay remain measured. The proof binds validation, native declaration construction, catalog reads and every schema edit. Altering readonly admitted records, modifying the private catalog out of band or a custom backend returning fabricated metadata are outside this proof.

Bound dependencies: [packages/core/src/store/table-writes.ts](../packages/core/src/store/table-writes.ts), [packages/core/src/store/catalog.ts](../packages/core/src/store/catalog.ts), [packages/core/src/store/column-set.ts](../packages/core/src/store/column-set.ts), [packages/core/src/store/table.ts](../packages/core/src/store/table.ts).

## applier-native-host-name-errors

Source: [packages/core/src/store/applier.ts](../packages/core/src/store/applier.ts).

Counters: branches at 162:25, arm 1.

This catch encloses only checkName(column.host, label). The admitted host field is a primitive string. checkName validates it with a native regular expression and explicitly throws new Error on failure; its error message stringifies that string and has no application callbacks. Every caught value is therefore an Error. Only the non-Error String fallback is excluded. Invalid host names and host-column shapes remain measured. Both complete modules bind the call and validator. Fabricated non-string host objects with throwing getters or toJSON, and replaced native validation or JSON methods, are outside this proof.

Bound dependencies: [packages/core/src/contracts/names.ts](../packages/core/src/contracts/names.ts).

## read-plan-validated-inner-match

Source: [packages/core/src/store/read-plan.ts](../packages/core/src/store/read-plan.ts).

Counters: branches at 299:59, arm 0.

The private existsUses helper calls checkMatch before looking up each matched inner column. checkMatch accepts only a nonempty match whose length fits a leading key or index prefix and contains every distinct name in that prefix. ColumnSet constructs its key and indexes with orderColumns and indexColumns, which reject duplicate and absent column names and copies each validated order. Equal match and prefix lengths therefore leave no unmatched or extra name: every inner key is present in byName. The missing-inner-column arm cannot run for an intact declaration. The enclosing column can still be missing and its error arm stays measured. Invalid query matches, invalid declarations, missing outer columns, incompatible types and unserved sets remain measured. Hashes bind declaration construction and both checks. Mutating readonly declaration maps or fabricating internal Bound metadata is outside this proof.

Bound dependencies: [packages/core/src/store/expression.ts](../packages/core/src/store/expression.ts), [packages/core/src/store/column-set.ts](../packages/core/src/store/column-set.ts), [packages/core/src/store/table.ts](../packages/core/src/store/table.ts).

## tool-private-running-start-time

Source: [packages/durable/src/agents/tool-execution.ts](../packages/durable/src/agents/tool-execution.ts).

Counters: branches at 971:2, arm 1; branches at 1155:6, arm 0.

The tool settlement helper executes through the scheduler gated commit, which requires a running task. Transaction stageTask preserves an existing startedAt or assigns the host clock whenever it stages running state. Scheduler open first converts recovered running tasks to pending, and reserve stages pending or woken work as running before invocation. A task already running in that scheduler was staged through the same rule. The public Tx does not expose replacement of task records. Thus a successful tool settlement always sees a defined startedAt and assigns durationMs before creating a nested result; summary is private and receives that result immediately without an external callback or await. Only the missing-start-time branch in settle and the missing-duration arm in that summary are excluded. Detached cards, restored checkpoints, error results, aborts, progress, normal timing and missing stored receipts remain measured. A host clock must return its documented numeric result; fabricated task runtimes, direct private phase calls and backend mutation outside Session ownership are outside this argument.

Bound dependencies: [packages/durable/src/tasks/scheduler.ts](../packages/durable/src/tasks/scheduler.ts), [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts), [packages/durable/src/conversations/live-progress.ts](../packages/durable/src/conversations/live-progress.ts).

## transaction-private-document-acquisition

Source: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts).

Counters: branches at 431:4, arm 1.

The private latest map receives document edits only from fork-copy planning, doc and retireDoc. A fork copy has target kind copy and may have no acquisition. Every ordinary doc edit installs an acquisition promise synchronously after insertion; its async acquire helper cannot run an external continuation before that assignment. Repeated doc calls therefore take the acquisition branch. retireDoc sets retire true, which bypasses this block entirely. No runtime path deletes or clears an acquisition promise. Consequently a nonretiring previous edit without an acquisition always has a copy target; the opposite arm of the copy test cannot execute. Only that arm is excluded. Fork acquisition, repeated/concurrent access, retirement/recreation, rejected acquisition and settled transactions remain measured. The complete module binds every map insertion and every edit-field assignment; reflective private mutation or replacing native Promise/Map operations is outside this proof.

## generation-private-nonempty-history

Source: [packages/durable/src/agents/generation-task.ts](../packages/durable/src/agents/generation-task.ts).

Counters: statements at 191:30; branches at 191:4, arm 0.

Generation prepare returns failNothingToAnswer unless its captured context contains a user or tool-result message. That context is derived from an existing visible entry. Entries are append-only through the Session/Tx API: there is no entry deletion, and head resets and forks retain their visible prefix. After any awaits, tx.latestEntryId therefore still has a visible entry in this same conversation. Additional system entries can only supply a later cutoff. The missing-cutoff throw and its true arm cannot execute with a conforming Storage owned by this Session. Only those two counters are excluded. Empty conversations, missing models, missing user input, prompt changes, compaction, fork ancestry and real storage failures remain measured. Hashes bind the producer, immutable entry contract, mutation path and guarded reads. A custom Storage that deletes previously visible committed entries, direct private phase calls or mutation outside Session ownership is outside this proof.

Bound dependencies: [packages/durable/src/agents/model-context.ts](../packages/durable/src/agents/model-context.ts), [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts), [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/session/keys.ts](../packages/durable/src/session/keys.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts).

## session-private-pin-balance

Source: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts).

Counters: branches at 1036:18, arm 1.

Each private pin increments the incarnation count and creates a release closure with a private pinned flag. That closure decrements at most once; deletion occurs only when the count reaches zero. No other runtime path removes an individual pin count. The only bulk clear is in close, after synchronous close listeners detach all attached document observers and release their pins. Retire/recreate and task-terminal observation also release through the same idempotent closure. UnloadDocuments does not clear pins. Therefore a live release closure always finds its count; the nullish default of one is unreachable through the package API. Only that fallback arm is excluded. Repeated stop, shutdown, document retirement, multiple observers, task retirement and listener failure remain measured. Hashes bind both detach implementations and all pin-map writes; overriding private session machinery or native Map operations is outside this proof.

Bound dependencies: [packages/durable/src/session/observer.ts](../packages/durable/src/session/observer.ts), [packages/core/src/watch.ts](../packages/core/src/watch.ts).

## edit-committed-diff-first-change

Source: [packages/durable/src/tools/edit.ts](../packages/durable/src/tools/edit.ts).

Counters: branches at 108:11, arm 0.

The edit tool obtains primitive baseContent and newContent from applyEditsToNormalizedContent, which throws if its result equals the original normalized content. The returned baseContent is that original content, so every successful edit reaches generateDiffString with unequal strings. Its fixed diffLines call uses no comparator, ignored whitespace, ignored final newline, edit limit or timeout. The installed line tokenizer preserves the input when nonempty tokens are joined; equality is exact. A completed diff of unequal strings therefore contains at least one added or removed component. generateDiffString assigns firstChangedLine before emitting the lines of any such component, even if its split line array is empty. Consequently the successful tool result cannot omit firstChangedLine. Only that conditional empty-object arm is exempt. Public equal-string diff calls, rejected no-op edits, fuzzy matches, line endings, rendering and actual file failures remain measured. Hashes bind the producer, renderer, installed diff implementation, entry and package version. The argument assumes native strings/arrays and unmodified vendor exports and prototypes; monkeypatching the shared diff instance or module resolution is outside the proof.

Bound dependencies: [packages/durable/src/tools/edit-diff.ts](../packages/durable/src/tools/edit-diff.ts), [node_modules/diff/package.json](../node_modules/diff/package.json), [node_modules/diff/libesm/index.js](../node_modules/diff/libesm/index.js), [node_modules/diff/libesm/diff/line.js](../node_modules/diff/libesm/diff/line.js), [node_modules/diff/libesm/diff/base.js](../node_modules/diff/libesm/diff/base.js), [node_modules/diff/libesm/util/params.js](../node_modules/diff/libesm/util/params.js).

## writer-failure-recorded-before-wrap

Source: [packages/durable/src/session/commit-writer.ts](../packages/durable/src/session/commit-writer.ts).

Counters: branches at 204:27, arm 1.

Writer is private to SessionImpl: the sole runtime construction binds fail to SessionImpl.fail and failure to its private failure field. That field is assigned an error record before fail invokes the mutation line, close or reporting, and no runtime path clears it. Both callers of the private failed wrapper run after fail: the outer storage runner catch calls it directly after fail, and the rejected-part loop reaches it only after a rejection or stopped publication caused fail in the preceding block. Every path that creates a rejected part without an own error has already set stopped. An existing failure is retained by fail, including when its error value is undefined. Therefore the wrapper always sees a failure record and cannot select its fallback arm. Only this branch arm is exempt. Backend refusal, thrown storage errors, listener errors, lost receipts, publication failures and shutdown remain measured. Full source hashes bind the two callers, all failure-field writes, the sole runtime subclass and public package boundaries. Unsupported replacement of internal methods or private field mutation is outside this proof.

Bound dependencies: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/runtime.ts](../packages/durable/src/runtime.ts), [packages/durable/src/index.ts](../packages/durable/src/index.ts), [packages/durable/package.json](../packages/durable/package.json).

## watch-relevant-strict-descendants

Source: [packages/durable/src/environments/node-watch.ts](../packages/durable/src/environments/node-watch.ts).

Counters: branches at 44:15, arm 1.

relevant is a private helper with one caller: the right operand of inside(target.path, path) || relevant(target, path) in the native event handler. Equal paths satisfy that first operand and skip relevant. Inside relevant, the reverse containment guard returns before computing a subpath for unrelated paths. Thus every path reaching relative(target.path, path) is a strict descendant and its normalized relative path is nonempty. Only the empty-subpath conditional arm is exempt. Root events, ancestor events, sibling rejection, hidden exclusions, recursion, native notifications and polling stay measured. The full module binds the helper and its only caller. Standard node:path behavior for the normalized primitive paths produced by the watcher is assumed; replaced path functions or reflective calls to private code are outside this proof.

## contract-fingerprint-distinct-members

Source: [packages/core/src/contracts/fingerprint.ts](../packages/core/src/contracts/fingerprint.ts).

Counters: branches at 38:68, arm 1.

The private members function builds its sort input from five native Maps in one owned contract shape. Declaration checks member kinds before materialize: a name in two different member kinds is rejected. Local declarations enumerate unique own keys into exactly one kind. Evolution clones those Maps, rejects a new name already present in any kind, and rechecks kind consistency after additions. Removing a member cannot introduce duplicates. The materialization inputs are private snapshots and no application callback runs while their primitive names are sorted. Therefore the comparator cannot receive equal names; only its final zero arm is exempt. Duplicate declarations and invalid kind changes remain measured at their earlier checks. The bound declaration, evolution and contract-data modules cover the producers and materialize callers. Mutating internal metadata through unsupported reflection or replacing native Map and sort functions is outside this proof.

Bound dependencies: [packages/core/src/contracts/declare.ts](../packages/core/src/contracts/declare.ts), [packages/core/src/contracts/evolve.ts](../packages/core/src/contracts/evolve.ts), [packages/core/src/contracts/contract.ts](../packages/core/src/contracts/contract.ts).

## table-fingerprint-distinct-keys

Source: [packages/core/src/store/table.ts](../packages/core/src/store/table.ts).

Counters: branches at 153:54, arm 0.

The private ordered helper is called only for Object.entries(columns) and the native indexes Map. Its sole runtime caller is TableDefinition construction in this same module: record is a fresh Object.fromEntries result, and indexes is a fresh Map filled with set. Thus both iterables have distinct primitive string keys. The comparator has no callback or mutation capable of changing those keys; its a === b arm cannot execute. Only that arm is exempt. Key order, duplicate declarations, invalid columns, host indexes and fingerprint changes stay measured. The complete source binds the helper and its only caller. This does not cover fabricated ReadonlyMap implementations or direct internal-helper calls outside the package contract.

## indexeddb-initial-upgrade-version

Source: [packages/durable/src/storage/indexeddb.ts](../packages/durable/src/storage/indexeddb.ts).

Counters: branches at 275:3, arm 1.

IndexedDbStorage.open always requests database version 1. A conforming IndexedDB factory fires upgradeneeded only when the existing version is lower than the requested version; absence of a database is represented by oldVersion 0. Database versions are positive integers, so 0 is the only possible lower version. An existing version 1 opens without that event, and an existing version above 1 rejects with VersionError. Thus this listener cannot receive an oldVersion other than 0 through its fixed open call. Only its false branch is exempt. Creation, reopening, rejected versions, missing metadata, request/transaction failures and closing stay measured. The complete module binds the requested version and listener. Custom factories that synthesize invalid IndexedDB events and reflective event injection are outside this proof.

## applier-native-table-name-errors

Source: [packages/core/src/store/applier.ts](../packages/core/src/store/applier.ts).

Counters: branches at 35:26, arm 1.

The table-name catch surrounds only iteration over parts and checkName(part, label). parts was just constructed by native split on the table name, so every part is a primitive string. checkName uses native regexp validation and JSON.stringify on that string, and explicitly throws new Error when validation fails. There are no application callbacks or mutable input reads within the try block. Every caught value is therefore an Error instance, and only its non-Error String(error) fallback is exempt. Invalid table names, malformed table structure, invalid columns, host-column errors and replay failures stay measured. Both complete modules bind the private call and validator. Replaced string/regexp/JSON intrinsics and non-string values violating the admitted StoreWrite shape are outside this proof.

Bound dependencies: [packages/core/src/contracts/names.ts](../packages/core/src/contracts/names.ts).

## native-flush-handle-kind

Source: [packages/durable/src/environments/node.ts](../packages/durable/src/environments/node.ts).

Counters: branches at 151:4, arm 0; statements at 151:45.

flushFile opens its handle with native fs.promises.open(target, "r+"), which requests read/write access. Native writable opens reject directory inodes with EISDIR (or the corresponding Windows directory-open failure); only successful handles reach handle.stat(). An open descriptor keeps its original inode and file kind across path replacement, renaming and unlinking. Thus a successful writable handle cannot report isDirectory() true. Only that true branch and its throw statement are exempt. Directory rejection by open, missing files, permissions, sync failures, cancellation and handle cleanup remain measured. The complete Node environment module binds the writable open and fstat. Native-handle mocks, replaced filesystem methods and nonconforming filesystems are outside this argument.

## snapshot-distinct-own-keys

Source: [packages/core/src/contracts/snapshot.ts](../packages/core/src/contracts/snapshot.ts).

Counters: branches at 38:48, arm 1.

entries() constructs result only by iterating Reflect.ownKeys(value). Native Reflect.ownKeys has no duplicate keys; a Proxy returning duplicate own keys throws before this sort. Symbol keys throw, and non-enumerable metadata keys are skipped rather than copied twice. The resulting array consists of fresh pairs whose first elements are distinct primitive strings. No pair or key is changed before or during the native sort. Consequently a comparator invocation cannot have equal keys, and only the final zero arm of a > b ? 1 : 0 is unreachable. The whole snapshot module binds construction and the comparator. Duplicate schema properties are represented by one object property; unsupported accessors, symbols and malformed schemas keep their measured rejection paths. Replaced native Reflect or Array intrinsics are outside this argument.

## codemode-private-call-rows

Source: [packages/durable/src/codemode/codemode.ts](../packages/durable/src/codemode/codemode.ts).

Counters: branches at 649:2, arm 1.

ScriptCall is private to this module and its rows Map never escapes. called() converts global model calls first, then creates a row for every resulting tool call before placing that call in held, waiting, or replay execution. Existing rows are retained for repeated IDs. The only callTool callers are the tool-only replay branch and the tool arm of launch(); launch receives calls from those same private queues. No method deletes or clears rows, including cancellation and completion. Therefore resolving executeTool for any admitted tool call implies rows.has(call.id), so the false arm of row !== undefined cannot execute through these callers. Tool errors, missing tools, cancellation, replay disagreement and late results remain measured. The bound whole module contains all row mutations and every callTool caller. This excludes reflection into this unexported class and custom sandboxes that violate the serialized-call contract by mutating a call after delivery.

## jsonl-private-replay-error-objects

Source: [packages/durable/src/storage/jsonl/storage.ts](../packages/durable/src/storage/jsonl/storage.ts).

Counters: branches at 450:5, arm 1.

This catch surrounds only replay into the private MemoryStorage instance, not file-system reads or storage callbacks. Marker and sidecar payloads were constructed by native JSON.parse without a reviver, validated by wire parsers, and rebuilt as ordinary objects and arrays. They contain no getters, proxies, functions, symbols or cycles. Memory preparation copies and freezes those values; its claim, address, version, duplicate-content and sequence checks throw Error objects. Copy resolution wraps every caught failure in Error. Its delta path applies the bound immutable delta functions, whose explicit rejections extend Error and whose remaining native array/object/string operations also throw Error objects under standard intrinsics. Applying the prepared replay only updates private maps, arrays, numeric cursors and document indexes, without invoking application callbacks. Therefore every caught replay failure is an Error, and only the non-Error cause fallback is exempt. Malformed data, invalid operations, missing bases, record collisions and replay corruption remain covered. This does not exempt caller-controlled writes to the public MemoryStorage API, injected prototype replacements, altered intrinsics or memory exhaustion. Complete source hashes bind parsing, replay, error construction and delta operations.

Bound dependencies: [packages/durable/src/storage/jsonl/wire.ts](../packages/durable/src/storage/jsonl/wire.ts), [packages/durable/src/storage/memory.ts](../packages/durable/src/storage/memory.ts), [packages/durable/src/identifiers.ts](../packages/durable/src/identifiers.ts), [packages/durable/src/errors.ts](../packages/durable/src/errors.ts), [packages/core/src/json-changes/index.ts](../packages/core/src/json-changes/index.ts).

## writer-private-failure-disjunction

Source: [packages/durable/src/session/commit-writer.ts](../packages/durable/src/session/commit-writer.ts).

Counters: branches at 180:62, arm 1.

The inner else-if(stopped) is reached only inside if(rejection || stopped) and after the immediately preceding if(rejection) evaluated false. Both variables are locals of this one #store invocation. rejection is assigned only in the earlier storage catch; stopped is assigned only in the preceding for-loop. Neither local is assigned or captured by a callback between the outer and inner conditions, including across the intervening microtask yield. The filter and map callbacks read private rejection records and do not write either variable. Therefore reaching this inner test implies stopped is defined, and its missing else arm has no execution path. Only that branch arm is exempt. Commit refusal, storage exceptions, publication failures, an externally failed session, report failures, pending writes and all surrounding cleanup remain measured. This proof needs only the complete Writer source hash and standard language control flow.

## ownership-null-parent-is-conversation

Source: [packages/durable/src/tasks/ownership.ts](../packages/durable/src/tasks/ownership.ts).

Counters: branches at 154:4, arm 1.

The guarded branch is reached only when #parent(child) returned null. Its numeric-child path returns undefined for an absent task, or taskParent(task), whose nullish expression returns either the non-null owner or a c-prefixed conversation string. That path cannot return null. Only the conversation-child path can read null from the conversation-owner map. Therefore the preceding parent===null check implies typeof child===string. The missing else arm has no supported execution path. The entire private parent function, taskParent and relink loop are bound together. This argument does not exclude undefined parents, missing tasks, unknown owners, pruning, load failures or any branch with a public callback.

## task-graph-validated-conversation-owner

Source: [packages/durable/src/tasks/task-graph.ts](../packages/durable/src/tasks/task-graph.ts).

Counters: branches at 245:3, arm 1.

The graph mount initially scans every nonterminal task, without a conversation or registry filter. Each subsequent stored publication applies all task records to its private current view before projecting any conversation records. Transaction.#assemble rejects every owned conversation whose current owner is absent, completing, terminal or abort-marked. Its current task lookup includes the same staged replacements that feed the task publications. Thus an accepted owned-conversation publication always refers to a retained nonterminal graph node: an existing node was scanned or published earlier, or its creation/replacement appears in the first task pass of this publication. A terminal replacement cannot be combined with that conversation write because assembly refuses the whole commit. The focused atomic-refusal regression verifies this producer boundary. Only the false arm of current(key)!==undefined for an owned conversation is exempt. Custom storage that violates the Storage contract, externally mutating readonly graph snapshots or invoking private publication callbacks are outside this proof. Ordinary storage failures, unregistered task types, inactive tasks, listener failures and task completion remain measured.

Bound dependencies: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts), [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/session/commit-writer.ts](../packages/durable/src/session/commit-writer.ts), [packages/durable/src/session/mutation-queue.ts](../packages/durable/src/session/mutation-queue.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts).

## deferred-private-prepared-adoption

Source: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts).

Counters: statements at 442:3.

The catch encloses only Transaction.adoptHeld, before clocks, timers, backend publication listeners or document observers run. The transaction has already settled successfully: it prepared each edit once and sealed its draft API. holdable rejects copied, newly created, retired, non-conversation or non-document writes. An unchanged existing-document plan still owns a prepared change and is only aborted; every changed plan owns a prepared change made by that exact loaded tracker. The mutation line serializes preparation. Session.#load waits on the address writer gate before reusing a tracker; writeKeys includes every changed document address, and Writer opens that gate only after its one-shot publication finishes. Cache unloading likewise drains the writer before dropping trackers. Consequently no supported concurrent transaction can adopt, abort or stale these private prepared objects before adoptHeld consumes them. The tracker adoption checks cannot fail, and its remaining operations only update private ordinary fields, arrays, maps and WeakRefs. No application callback runs in those operations. Only the return from this adoption-failure catch is exempt; storage failures, scope exceptions, timer failures and observer failures remain measured. This argument covers the declared public Session/Tx contract and the runtime's internal callers, not calls to private-module Transaction.discard/adopt methods on a sealed transaction, altered JavaScript intrinsics or memory exhaustion. Complete source hashes bind the producers, preparation/abort/adopt operations, gates, cache unloading, consumers and public type/export boundaries.

Bound dependencies: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts), [packages/durable/src/session/commit-writer.ts](../packages/durable/src/session/commit-writer.ts), [packages/durable/src/session/mutation-queue.ts](../packages/durable/src/session/mutation-queue.ts), [packages/durable/src/session/keys.ts](../packages/durable/src/session/keys.ts), [packages/durable/src/documents.ts](../packages/durable/src/documents.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts), [packages/durable/src/index.ts](../packages/durable/src/index.ts), [packages/durable/package.json](../packages/durable/package.json), [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

## inbox-stable-position-selection

Source: [packages/durable/src/conversations/inbox.ts](../packages/durable/src/conversations/inbox.ts).

Counters: branches at 76:2, arm 0; statements at 76:29; branches at 89:2, arm 0; statements at 89:29.

applyBoundary first partitions the positions in one transaction-local inbox: writes contains only mode write; users contains only steer/followUp. The writes loop appends entries and places or settles submissions; neither operation changes that draft inbox or calls extension code. appendEntry can await record lookup and ID allocation, but another transaction cannot access this isolated draft. The users loop likewise only appends entries and places submissions. The inbox is spliced only after both loops finish. Thus the indexed modes still have their selected classifications, so neither repeated refusal/continue arm executes. Internal callers obtain the boundary locally from the same transaction and do not expose it to hooks. Only InboxDoc and its data types, not applyBoundary, are in package exports. Corrupt private-module calls, mutation of native intrinsics and callbacks that somehow obtain another transaction's private draft are outside the supported contract.

Bound dependencies: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts), [packages/durable/src/agents/generation-task.ts](../packages/durable/src/agents/generation-task.ts), [packages/durable/src/conversations/submissions.ts](../packages/durable/src/conversations/submissions.ts), [packages/durable/src/index.ts](../packages/durable/src/index.ts), [packages/durable/package.json](../packages/durable/package.json).

## deferred-hold-conversation-scope

Source: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts).

Counters: branches at 551:20, arm 1.

The private holds map starts empty. Its only insertion is #hold, reached with the result of Transaction.holdable. That producer rejects every plan unless its existing record has conversation scope, latest history and initial fork behavior. #hold retains that same loaded record. Later map operations select, remove or clear those holds and never insert a new kind or replace their records. Document record scope is immutable under the Storage contract. Therefore every hold selected by #storeHeld has conversation scope, and the undefined conversationId fallback cannot execute. Session- and task-scoped changes still use ordinary stored commits and remain measured. The producer and all map mutation/selection sites are bound by complete source hashes.

Bound dependencies: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts).

## conformance-asserted-snapshot-shapes

Source: [packages/durable/src/conformance/storage-conformance.ts](../packages/durable/src/conformance/storage-conformance.ts).

Counters: branches at 276:3, arm 1; branches at 279:4, arm 0; statements at 279:31; branches at 978:2, arm 0; statements at 978:29.

The conformance case first asserts deep equality of its entry data, task state and submission detail against fixed plain JSON fixtures. A functioning assertion adapter rejects different shapes before execution reaches the repeated pending-state check or array guard. The intervening nested-count mutations do not change items, codes or task status. Likewise the document-copy case asserts the exact observed plain JSON value, including its items array, immediately before checking that array again. There is no await or callback between each successful assertion and the repeated check. Thus the pending-state false arm and these two array-refusal branches and throws are unreachable for valid JSON snapshots with conforming assertions. Incorrect snapshots still fail at the preceding assertions and remain tested. Assertion functions that silently accept unequal values, mutating accessors and replacing standard array intrinsics are outside this argument. The separate later reread of replacement rows is not exempt, since it can observe a new backend result.

Bound dependencies: [packages/durable/src/conformance/assertions.ts](../packages/durable/src/conformance/assertions.ts), [packages/durable/src/conformance/types.ts](../packages/durable/src/conformance/types.ts).

## memory-status-index-membership

Source: [packages/durable/src/storage/memory.ts](../packages/durable/src/storage/memory.ts).

Counters: branches at 116:1, arm 1.

The private task and submission maps and their status indexes start empty. Their only insertion/update paths are the synchronous task and submission cases of #applyRow. A new row inserts its ID into the selected status index before storing the row; an unchanged status retains the same index; a changed status removes from the previous index and inserts into the new one before storing the replacement. remove has exactly those two callers, each guarded by an existing previous row and a changed status. No map or index escapes, no callback or await occurs during those operations, and stored writes are detached and frozen before application. Induction over row applications therefore puts every previous ID in the selected old-status index, so the removal-miss arm cannot execute. Out-of-order prepared commits and multiple updates retain this membership invariant. Normal status transitions and sorted scans remain measured.

## jsonl-native-utf8-error

Source: [packages/durable/src/storage/jsonl/storage.ts](../packages/durable/src/storage/jsonl/storage.ts).

Counters: branches at 325:5, arm 1.

The guarded statement calls the native fatal TextDecoder.decode method on a native Uint8Array subarray. Malformed UTF-8 throws a same-realm TypeError; other native argument failures are also Errors. No custom callback runs in the guarded expression. Only the non-Error cause fallback in this catch is exempt. Invalid UTF-8 and its corruption error remain measured. Replacing TextDecoder or native byte-view methods is outside this argument.

## jsonl-native-parser-error

Source: [packages/durable/src/storage/jsonl/wire.ts](../packages/durable/src/storage/jsonl/wire.ts).

Counters: branches at 64:70, arm 1.

The private decode helper calls the standard JSON.parse intrinsic on a primitive string, without a reviver or any user callback. Every parse failure is a same-realm Error. Only the non-Error cause fallback is exempt. Invalid complete markers and sidecars, including their corruption error and cause, remain measured. Replacing JSON.parse or supplying objects instead of the supported string input is outside this argument.

## node-binary-reader-explicit-follow-option

Source: [packages/durable/src/environments/node-files.ts](../packages/durable/src/environments/node-files.ts).

Counters: branches at 239:41, arm 0.

openRegular is a private helper with exactly one call, inside openBytes, and that call always supplies its noFollow boolean. The only shipped caller of openBytes is NodeExecutionEnv.openBinaryReader, which supplies options?.noFollow === true even when options is absent. Neither helper module is a package export. Therefore the default-argument expression on openRegular cannot execute through the package API. Both true and false byte-reader behavior, regular-file acquisition failures and symbolic-link handling remain measured; only this private default parameter counter is exempt.

Bound dependencies: [packages/durable/src/environments/node.ts](../packages/durable/src/environments/node.ts), [packages/durable/package.json](../packages/durable/package.json).

## tool-search-ranked-name-presence

Source: [packages/durable/src/tool-search/tool-search.ts](../packages/durable/src/tool-search/tool-search.ts).

Counters: branches at 61:21, arm 1.

Tool discovery builds the local document array synchronously from the deferred tool array, and rankDocuments returns names only from that array by map, filter, sort and slice. The subsequent find uses the same unchanged deferred tools; no await or extension callback intervenes between ranking and lookup. A supported ToolRegistration has a required string description, including an allowed empty string. Thus neither a missing ranked name nor a nullish description can reach the fallback. Both a nonempty and empty search result remain measured. Mutating getters or invalid tool records are outside this argument. The producer and tool contract are hash-bound with the consumer.

Bound dependencies: [packages/durable/src/search.ts](../packages/durable/src/search.ts), [packages/durable/src/runtime-types.ts](../packages/durable/src/runtime-types.ts).

## partial-arguments-filtered-root-change

Source: [packages/durable/src/agents/streaming-message-changes.ts](../packages/durable/src/agents/streaming-message-changes.ts).

Counters: branches at 88:5, arm 1.

PartialChanges.observe rejects and removes a tool block when its parser emits a root change that is not a set of a non-array object. Only the accepted changes enter the private block array. take transfers that array into the local batch, and restore only prepends previously accepted changes. The sole runtime caller in generation creates the batch locally and passes it unchanged to commit or restore; neither callbacks nor the public package API expose or replace it. Therefore a root change reaching commit always satisfies the repeated set/object test. Only that conditional false arm is exempt. Valid nested sets, appends, invalid streamed roots and publication retries remain measured. Manually constructed or mutated PartialCommit objects passed through a private module import are outside this proof.

Bound dependencies: [packages/durable/src/agents/generation-task.ts](../packages/durable/src/agents/generation-task.ts), [packages/durable/package.json](../packages/durable/package.json).

## transcript-private-pending-request-identity

Source: [packages/durable/src/conversations/transcript.ts](../packages/durable/src/conversations/transcript.ts).

Counters: branches at 97:3, arm 1.

#once inserts a native promise into the private loading map only when that key is absent. A second caller returns the same promise without replacing it. The only deletion is the single release callback registered on fulfillment and rejection of that exact promise; a native promise settles once, so only one of those registrations runs. Neither merge nor any loader callback can access or mutate the private map. Consequently the promise still owns its key when release checks it, and the mismatched identity arm cannot occur. Genuine failed loads, deduplicated simultaneous callers and retries remain measured. This assumes standard Map and Promise intrinsics, not global replacement.

## transaction-private-owner-presence

Source: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts).

Counters: statements at 613:15; branches at 613:3, arm 0; statements at 622:15; branches at 622:3, arm 0.

Before staging an owned conversation or a new owned task, Transaction reads and requires its owner through #currentTask. That method reads either a private staged record or the memoized #committedTask promise. The private task-edit map never deletes or resets an entry, and every staged replacement is a defined record. The newly created conversation copies its owner ID and new tasks copy their validated owner ID. Later assembly may observe that same owner as terminal, completing or abort-marked (all measured rejection paths), but cannot observe it absent. Readonly record contracts and the private map are assumed; no caller can remove that cached promise or substitute internal maps through the retained package API. The owner checks at initial acquisition remain required and measured.

Bound dependencies: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts), [packages/durable/package.json](../packages/durable/package.json).

## transaction-private-held-eligibility

Source: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts).

Counters: statements at 744:88; branches at 744:3, arm 0.

holdable first rejects any assembled write that is not document.change. Every plan containing content contributes that exact content to the assembled writes, and every retiring plan contributes document.retire. A plan with neither content nor retirement is skipped before this guard. For the remaining plan, neither retirement nor creation nor copy can pass the initial write-type filter. documentPlan produces document.change only from the existing loaded-document branch. Thus retirement, missing loaded state and non-change content cannot satisfy this later guard. Version and scope eligibility checks remain measured. The whole plan producer, assembly pass, filter and only Session callsite are hash-bound.

Bound dependencies: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts), [packages/durable/package.json](../packages/durable/package.json).

## transaction-private-copy-scope

Source: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts).

Counters: statements at 846:46; branches at 846:4, arm 0.

The only copy target staged by Transaction comes from prepareForkDocumentCopies. That producer builds an owned fresh scope literal with kind conversation and the new child conversation ID, independent of source-scope fields. documentPlan retains that record. Acquiring a copied document changes its target to a new-document target and therefore removes it from the copy branch. Adoption copies createdAt and possibly retiredAt, retaining the scope. No private plan is exposed for caller replacement. Thus a remaining document.copy publication cannot have a non-conversation scope. Raw Storage document.copy inputs and their validation remain measured; this proof concerns only Session-generated copy plans.

Bound dependencies: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts), [packages/durable/package.json](../packages/durable/package.json), [packages/durable/src/session/forks.ts](../packages/durable/src/session/forks.ts).

## transaction-private-held-scope

Source: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts).

Counters: branches at 801:3, arm 1.

Session creates its private held-document entries only from candidates returned by holdable, whose eligibility requires a conversation-scoped latest/initial document. Holds are keyed by globally unique immutable document ID and takeHeld obtains a hold only by the matching plan.record.id. A new-document plan is skipped before lookup. The existing plan record belongs to that same document incarnation and retains its immutable scope, so the successful hold lookup always has a conversation scope. Scope validation, document ID ownership and the sole host caller are bound. Fabricating an internal TransactionHost or replacing private held maps is outside the package API; raw Storage adapters remain responsible for their documented immutable-record contract.

Bound dependencies: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts), [packages/durable/package.json](../packages/durable/package.json), [packages/durable/src/documents.ts](../packages/durable/src/documents.ts).

## transaction-private-held-publication

Source: [packages/durable/src/session/transaction.ts](../packages/durable/src/session/transaction.ts).

Counters: branches at 871:5, arm 1.

takeHeld is the sole assignment of plan.held. It assigns only when plan.retire is false and then replaces plan.content with a document.change write. Session calls it after transaction settlement and membership admission, and passes the sealed transaction directly to writer adoption; no later path edits plans or calls takeHeld again before adoption. Consequently a plan with held metadata reaches the change publication branch, with type document and kind change. A retiring plan never receives held metadata. The fallback publication arm therefore cannot be selected. Real held retirement, held replacement, ordinary publication and observed/stored distinctions remain measured.

Bound dependencies: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts), [packages/durable/src/types.ts](../packages/durable/src/types.ts), [packages/durable/package.json](../packages/durable/package.json).

## nested-tool-settlement-normalized-content

Source: [packages/durable/src/agents/tool-execution.ts](../packages/durable/src/agents/tool-execution.ts).

Counters: branches at 983:18, arm 1; branches at 995:40, arm 1.

The private settle function has three callers. reject passes the new result from afterRuntimeResult; settleFromSlot also passes that normalizer result; execute passes the new result from prepareResult. Both normalizers return fresh object literals with own output and diagnostics fields after all extension callbacks, using bounded content and fresh arrays. The private build closures return those exact normalized objects. Neither object escapes to a callback that could delete or replace these fields before settle reads them. Therefore the nested settlement diagnostics and output nullish fallbacks cannot execute. Only these two repeated fallbacks are exempt; missing raw tool output, missing raw diagnostics, hook rewrites, errors, cancellation and schema validation remain measured. The whole owner binds all callers, both normalizers, the closures and the private consumer. Standard own-data object and array behavior is assumed, without replacing private methods or native intrinsics.

## generation-private-planned-models

Source: [packages/durable/src/agents/generation-task.ts](../packages/durable/src/agents/generation-task.ts).

Counters: branches at 549:30, arm 1.

The only caller of the private thresholdCompaction passes the freshly returned array from planSystemEntries in the same synchronous declaration. Every returned element comes from the private entry helper, which creates an own model field containing a system-message array. The baseline spread preserves that field and adds only edits; the remaining returns call entry directly or map patches through entry. Empty planner output has no flatMap callback. No await, publication or caller callback can access and remove these fresh model fields between planning and the private flatMap. Thus the per-entry absent-model fallback cannot execute. Only this fallback is exempt; section rendering, empty plans, token estimates and actual compaction thresholds remain measured. The complete caller and producer modules are hash-bound. This assumes standard own-data and array intrinsics without module replacement.

Bound dependencies: [packages/durable/src/agents/prompt-builder.ts](../packages/durable/src/agents/prompt-builder.ts).

## line-scanner-private-selected-range

Source: [packages/durable/src/environments/line-scan.ts](../packages/durable/src/environments/line-scan.ts).

Counters: branches at 58:3, arm 1.

Construction initializes decodedLine to the validated inclusive start line. It only increments for LF characters in the private count helper. push selects bytes beginning after the LF that reaches the start line and ending before the LF that would reach the exclusive end line. The bound UTF-8 decoder emits LF only for a selected byte 0x0a; malformed sequences and decoder flushing cannot synthesize LF from other bytes. Consequently the selected decoded stream contains at most end-start-1 LF characters for a finite end, and decodedLine stays at least start and below end for every loop iteration, including empty finish output and later chunks beyond the saved end. With an infinite end it remains finite and below Infinity. Only the false arm of this repeated bounds guard is exempt. Invalid ranges, byte offsets, chunk boundaries, BOMs, invalid UTF-8 and EOF stay measured. The complete scanner and decoder factory are hash-bound. Input chunks must remain stable during each synchronous push, with standard Uint8Array and TextDecoder behavior; concurrent shared-buffer mutation and replaced native methods are outside this argument.

Bound dependencies: [packages/durable/src/environments/decode.ts](../packages/durable/src/environments/decode.ts).

## runtime-default-client-identity

Source: [packages/durable/src/runtime.ts](../packages/durable/src/runtime.ts).

Counters: branches at 181:18, arm 1.

modelsGetter always passes DEFAULT_RUNTIME_IDENTITY as the first source to mergeClientIdentity. That exported const is initialized to an ordinary object and cannot be reassigned by a consumer. The source-bound merge loop initializes merged to an object for every truthy source before reading any fields, and never resets it. Therefore the call either returns a defined object or throws; it cannot return undefined. Mutating attribution fields, passing an absent user identity or throwing from a user getter does not make this nullish fallback execute. Only this repeated fallback is exempt. The caller, merging implementation and root export are hash-bound. This assumes ordinary module execution without replacing ESM imports, native intrinsics or the private caller.

Bound dependencies: [packages/ai/src/utils/identity.ts](../packages/ai/src/utils/identity.ts), [packages/ai/src/index.ts](../packages/ai/src/index.ts).

## image-private-header-byte-bounds

Source: [packages/durable/src/tools/image.ts](../packages/durable/src/tools/image.ts).

Counters: branches at 9:5, arm 1; branches at 9:28, arm 1; branches at 82:30, arm 1; branches at 83:31, arm 1.

The private little-endian u16 reads only complete native Uint8Array headers. BMP detection requires 26 bytes for DIB 12 (reads through byte 25), or 30 bytes for DIB 40 through 124 (through byte 29); its u32 reads stop at byte 17. GIF dimensions require 10 bytes and read through byte 9. All WebP dimensions require 30 bytes: VP8 reads through 29, VP8L through 24, and VP8X through 29. These are all little-endian callers; PNG and JPEG use the separately measured big-endian arm. No await or caller callback can shrink the native view between each length guard and read. The source-bound module contains every private reader and caller. This argument assumes genuine native byte views, stable native length semantics and standard intrinsics; it excludes fabricated views, shadowed length accessors, detached buffers during replaced built-ins and reflective calls to private readers. Short reads from the public ByteSource and big-endian fallbacks remain measured. Raw counters remain recorded.

## sqlite-nonempty-cache-iterator

Source: [packages/core/src/sqlite/node.ts](../packages/core/src/sqlite/node.ts).

Counters: branches at 37:3, arm 1.

NodeSqliteDatabase constructs a fresh native Map for its statement cache, and TransactionStatements shares that same Map. The private prepared method enters eviction only after setting the new entry and checking size greater than 256. It obtains keys().next() immediately, with no await, user callback or mutation between the positive size check and the iterator read. Thus done cannot be true. Only the false arm of this repeated nonempty guard is exempt. Cache growth, eviction, reuse, transaction lifecycle and native SQLite failures remain measured. The complete cache constructor and all private callers are source-bound. Standard native Map methods are assumed; replacing the instance methods or native prototypes is outside this argument.

## watch-private-normalized-options

Source: [packages/durable/src/environments/node-watch.ts](../packages/durable/src/environments/node-watch.ts).

Counters: branches at 138:50, arm 1; branches at 245:28, arm 1.

The private constructor creates a fresh ordinary options object and assigns both pollIntervalMs and maxDirectories with nullish defaults. No reference to this object escapes, no method mutates either field, and the object itself is never reassigned. Thus both later nullish fallbacks are unreachable. Zero, NaN, negative and explicit numeric options are not excluded; they are defined values. The complete constructor and consumers are source-bound. Standard native object behavior and unchanged private fields are assumed.

## watch-private-inventory-membership

Source: [packages/durable/src/environments/node-watch.ts](../packages/durable/src/environments/node-watch.ts).

Counters: branches at 243:4, arm 1; branches at 289:3, arm 0; statements at 289:28.

The private inventory Map only gains entries and never deletes them. walk is called for a root only after its observed entry is a directory, or for a child only after observing a directory entry. Its entries.get(path) cannot be absent. install builds wanted only from coverage keys produced for existing entries, or from targets and ancestors whose entries were just checked as directories. That same local entries Map never escapes or changes during installation. Consequently an installed wanted path cannot lack an inventory entry. Native watcher callbacks receive paths and cannot mutate this private inventory. Only those repeated membership guards are exempt; missing files, scan failures and watcher installation errors remain measured.

## watch-native-fallback-mode

Source: [packages/durable/src/environments/node-watch.ts](../packages/durable/src/environments/node-watch.ts).

Counters: branches at 320:2, arm 0; statements at 320:32.

fallback has one private caller in install. install returns immediately unless mode is native. Mode can change after construction only inside fallback, which always returns true after changing it to polling. Its caller immediately returns on that true result. There is no await, user callback or reentrant fallback invocation between the native guard and the repeated polling check. Therefore the repeated polling return is unreachable. Watcher creation errors, permission errors and the actual native-to-polling transition remain measured. The complete mode state machine is bound; no native function replacement or private-field mutation is assumed.

## watch-private-reported-ancestry

Source: [packages/durable/src/environments/node-watch.ts](../packages/durable/src/environments/node-watch.ts).

Counters: branches at 172:9, arm 1.

reported has only two callers. event calls it only after proving the event is an ancestor of a target or relevant to a target. synchronize calls it only for entries from inventory, whose paths are targets, ancestors, or discovered descendants of those targets. A descendant or target returns from the first check; an ancestor is found in the second. The targets are resolved copies, are private and never change. Thus the final nullish path fallback cannot execute. This binds all callers and inventory producers, with ordinary normalized Node paths and standard native Map and path operations.

## validator-resolved-reference-traversal

Source: [packages/core/src/data/validator.ts](../packages/core/src/data/validator.ts).

Counters: branches at 290:2, arm 1; statements at 294:9.

guardedReference has one local caller. Before calling it, validationSchema rejects local references for which TypeBox Pointer.Get returns undefined. Pointer.Get and guardedReference traverse the same decoded JSON Pointer fragments and use the same non-null object condition. If any intermediate value were primitive or absent, Pointer.Get would have returned undefined and the earlier guard would already have thrown. A primitive final value does not enter another iteration. The owned schema snapshot rejects accessors and copies ordinary data, so no getter can change the path between the two traversals. Only this repeated intermediate-node rejection is exempt. Unresolved references and malformed public schemas stay measured. The full validator, schema snapshot, installed pointer/guard implementations and their export chain are hash-bound. The argument excludes vendor replacement, getters that mutate schemas and reflective calls to private helpers.

Bound dependencies: [packages/core/src/contracts/snapshot.ts](../packages/core/src/contracts/snapshot.ts), [node_modules/typebox/package.json](../node_modules/typebox/package.json), [node_modules/typebox/build/value/index.mjs](../node_modules/typebox/build/value/index.mjs), [node_modules/typebox/build/value/value.mjs](../node_modules/typebox/build/value/value.mjs), [node_modules/typebox/build/value/pointer/index.mjs](../node_modules/typebox/build/value/pointer/index.mjs), [node_modules/typebox/build/schema/pointer/index.mjs](../node_modules/typebox/build/schema/pointer/index.mjs), [node_modules/typebox/build/schema/pointer/pointer.mjs](../node_modules/typebox/build/schema/pointer/pointer.mjs), [node_modules/typebox/build/guard/index.mjs](../node_modules/typebox/build/guard/index.mjs), [node_modules/typebox/build/guard/guard.mjs](../node_modules/typebox/build/guard/guard.mjs).

## delta-private-copy-containers

Source: [packages/core/src/json-changes/index.ts](../packages/core/src/json-changes/index.ts).

Counters: branches at 360:2, arm 0; statements at 360:25.

The copy arrow is local to copyPath and never escapes. Its only calls pass root after the outer container guard, or child after the loop container guard. Both are the same lexical values checked immediately before the calls. No callback, await, assignment or mutation can turn either object into a primitive between its guard and copy. Array arguments return from the earlier Array.isArray arm. Thus the inner non-container branch and throw cannot execute. Only that repeated guard is exempt; invalid roots, absent fields, primitive path children, unsafe segments, copying and caller errors remain measured. The full function, both callers and container predicate are bound in this source. The proof assumes standard native predicates and unchanged module-private code.

## delta-reorder-equal-lengths

Source: [packages/core/src/json-changes/diff.ts](../packages/core/src/json-changes/diff.ts).

Counters: branches at 272:1, arm 0; statements at 272:37.

The sole private reorder caller checks before.length === after.length in walkDiff. Its following equalJson checks only inspect ordinary immutable data and do not change either array. The same two arrays then enter reorder synchronously. Therefore the repeated unequal-length guard and return cannot execute. Different array lengths still exercise arrayRegion and remain measured. The complete planner and its local callers are bound. This proof applies to the documented immutable JSON revision trees with ordinary dense arrays and ordinary data properties. It assumes standard native Array, Map and arithmetic behavior. Proxy traps, getters that mutate the input, replaced built-ins and reflective calls to module-private helpers are outside this argument. Raw counters remain recorded.

Bound dependencies: [packages/core/src/json.ts](../packages/core/src/json.ts).

## delta-semantic-nonempty-regions

Source: [packages/core/src/json-changes/diff.ts](../packages/core/src/json-changes/diff.ts).

Counters: branches at 64:1, arm 0; statements at 64:38.

arrayRegion is the only semanticAnchors caller. It returns before planning when either remaining size is zero. All region endpoints come from whole-array bounds or monotone in-range matches from positional, subsequence, identity, greedy or semantic planners. Prefix and suffix removal cannot cross those bounds. The two native slices passed to semanticAnchors therefore each have positive length. Its empty-input arm and return cannot execute. Empty arrays, insertions, removals and empty gaps remain measured at the earlier region guards. The complete planner and its local callers are bound. This proof applies to the documented immutable JSON revision trees with ordinary dense arrays and ordinary data properties. It assumes standard native Array, Map and arithmetic behavior. Proxy traps, getters that mutate the input, replaced built-ins and reflective calls to module-private helpers are outside this argument. Raw counters remain recorded.

Bound dependencies: [packages/core/src/json.ts](../packages/core/src/json.ts).

## delta-identity-nonempty-tail

Source: [packages/core/src/json-changes/diff.ts](../packages/core/src/json-changes/diff.ts).

Counters: branches at 180:15, arm 1.

identityAnchors first builds nonempty index lists from its valid before range. A zero match count returns before the tail builder, and excessive counts return to the greedy planner. On the remaining path positive count proves at least one after position has one index candidate. The nested loop visits that candidate and lowerBound returns an integer from zero through the current values length. Both values and tails assign that same slot, beginning with slot zero, so the arrays stay dense and nonempty. Reading the final tails element cannot be undefined. Only this nullish fallback is exempt; zero matches, absent positions, greedy fallback and reconstruction remain measured. The complete planner and its local callers are bound. This proof applies to the documented immutable JSON revision trees with ordinary dense arrays and ordinary data properties. It assumes standard native Array, Map and arithmetic behavior. Proxy traps, getters that mutate the input, replaced built-ins and reflective calls to module-private helpers are outside this argument. Raw counters remain recorded.

## read-first-line-part

Source: [packages/durable/src/tools/read.ts](../packages/durable/src/tools/read.ts).

Counters: branches at 110:53, arm 1.

The private readText helper obtains head either from the empty string literal or its private prefix helper. prefix initializes a string, appends TextDecoder string results, and returns a string. Native split on the nonempty newline separator always returns at least one string, including an empty head or a leading newline. Its first element cannot be nullish. Only the first-line split fallback in the integral-offset truncation path is exempt. Fractional offsets, empty files, newline boundaries, short reads, truncation and diagnostic output remain measured. The complete helper, string producer and caller are bound. This assumes standard String and TextDecoder behavior, not modified native methods.

## sqlite-initial-schema-version

Source: [packages/durable/src/storage/sqlite/migrations.ts](../packages/durable/src/storage/sqlite/migrations.ts).

Counters: branches at 140:45, arm 1.

At module initialization SQLITE_MIGRATIONS is assigned the result of the synchronous createSqliteMigrations call. Every successful call returns a fresh three-element array literal whose final object has the numeric own version property 3. The next module statement reads that final object and version before any await, caller callback or external module access can intervene. The hash-bound default schema contains plain own string fields; construction has no asynchronous yield. The exported array may be mutated after module evaluation, but this already-computed constant is not recomputed. Therefore its zero-version nullish fallback has no execution path. Only that fallback is exempt. Custom schemas, migration errors, no-op application, upgrades and all migration statements stay measured. This assumes standard Array.at and ordinary module evaluation without replaced native prototypes.

Bound dependencies: [packages/durable/src/storage/sqlite/schema.ts](../packages/durable/src/storage/sqlite/schema.ts).

## native-watch-explicit-event-flag

Source: [packages/durable/src/environments/node-watch.ts](../packages/durable/src/environments/node-watch.ts).

Counters: branches at 174:22, arm 0.

NodeFileWatcher's JavaScript-private event method has one call site, the callback installed by its private install method. That call always supplies a second argument computed by name === null. Strict equality produces a boolean for every callback value, including an absent or malformed filename, and cannot produce undefined. The event method's default-argument expression therefore has no caller. Only that default counter is exempt. Both known and unknown filenames, in-scope and unrelated events, stopped watchers, debouncing and polling remain measured. The complete class is hash-bound, including the private method and its sole caller. JavaScript private fields prevent an external caller from invoking that method with an omitted argument. This argument assumes ordinary JavaScript execution and unmodified loaded source.

## completions-single-grammar-close

Source: [packages/ai/src/api/openai/completions.ts](../packages/ai/src/api/openai/completions.ts).

Counters: branches at 363:6, arm 1.

Each custom-input state creates a private grammar buffer with closed false. Streaming only appends input; the Chat Completions adapter has one closer call, in finalization. The state is removed from the private map before calling that closer, with no callback or await between lookup, deletion and closing. The helper returns a string whenever its buffer is not already closed; finalInput is undefined, so no other successful return is possible. A duplicated public ToolCall object now fails at its second state lookup before it can close the buffer again. That exposed-partial case is exercised through the public stream API; it is not excluded. Only the finalizer test arm for an undefined closing delta is exempt. The complete adapter and grammar helper bind all buffer construction, writes, appends, consumers and close calls. Public partial replacement, malformed input, duplicate blocks and actual closing events remain measured. The argument assumes the declared content variants and standard collection, string and JSON intrinsics; no private state or buffer is exposed to callers.

Bound dependencies: [packages/ai/src/api/shared/constrained-sampling.ts](../packages/ai/src/api/shared/constrained-sampling.ts).

## anthropic-strict-error-inheritance

Source: [packages/ai/src/api/anthropic/messages.ts](../packages/ai/src/api/anthropic/messages.ts).

Counters: branches at 146:24, arm 1.

The strict-tool fallback is admitted only by mayDowngrade after error instanceof Anthropic.APIError succeeds. The bound SDK package maps its ESM entry to index.mjs, which exports Anthropic from client.mjs. That class inherits BaseAnthropic.APIError, assigned from core/error.mjs; APIError extends AnthropicError, which extends the native Error. With standard instanceof and unchanged Error and SDK prototypes/exports, a value admitted by APIError must also be an Error. No error reassignment or prototype change occurs between the admission and diagnostic. Only the non-Error formatting arm is exempt. Actual request rejection, strict-limit detection, downgrade retries and diagnostic emission remain measured. The complete owner and the four SDK entry, binding, class and package files are hash-bound. A dependency update invalidates the proof rather than relying on a remembered SDK hierarchy. Cross-realm plain errors do not satisfy this exact same-realm APIError check; altered intrinsics, custom Symbol.hasInstance or patched SDK class exports are outside the argument.

Bound dependencies: [node_modules/@anthropic-ai/sdk/package.json](../node_modules/@anthropic-ai/sdk/package.json), [node_modules/@anthropic-ai/sdk/index.mjs](../node_modules/@anthropic-ai/sdk/index.mjs), [node_modules/@anthropic-ai/sdk/client.mjs](../node_modules/@anthropic-ai/sdk/client.mjs), [node_modules/@anthropic-ai/sdk/core/error.mjs](../node_modules/@anthropic-ai/sdk/core/error.mjs).

## delta-array-parent-key

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 546:1, arm 0; statements at 546:30.

nodeFor is the sole constructor and writer of parentKind and parentKey. Its root caller supplies no parent. Its only child caller is publicValue, which always supplies a string object key or numeric array key. It assigns kind zero for a root or a string parent key, and assigns the array kinds one and two for numeric child keys. The locate string-key guard is after the kind-zero branch has returned. Neither field is subsequently written. The array case therefore cannot have a string key. Only that arm and its return statement are exempt. Detached handles, inserted elements, moves and every real lookup remain measured. The complete tracker binds all construction, writes and callers; private nodes do not escape the declared public API. The argument assumes the documented ordinary immutable acyclic JSON tree and standard JavaScript intrinsics.

## delta-raw-array-layout

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 258:1, arm 0; statements at 258:18.

rawAt has two callers. locate initializes the parent slots before indexOf and rawAt. arrayOperations calls rawAt only for a nonempty region of a node in the private dense map. Such a node obtained its slots either in locateDense or in emit own-array collection before it entered that map. No callback, await or slot-clearing operation intervenes before these reads. An absent layout is therefore impossible at rawAt. Only its absent-layout arm and direct-base return are exempt. Empty regions, structural edits and actual entry lookup stay measured. Both the complete tracker and layout are bound, including layout initialization, dense-map producers, all callers and cleanup. The documented immutable strict JSON tree, ordinary enumerable data fields, unchanged intrinsics and non-reentrant comparators/coercions are assumed.

Bound dependencies: [packages/core/src/json-changes/array-layout.ts](../packages/core/src/json-changes/array-layout.ts).

## delta-open-active-contexts

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 1292:3, arm 1; branches at 1292:7, arm 1.

register puts only a previous unfinished latest scope into the private active WeakRef set. Preparation, abort, failed preparation and stale cleanup call close and releaseContext, synchronously removing their scope reference from that set. A prepared candidate is closed before being returned to its caller. Consequently a surviving dereferenced scope different from the adopted scope is still open during the active-set loop. The first status comparison must be true; the prepared comparison is never evaluated and the outer false arm cannot execute. Only those two branch arms are exempt. Competing drafts, prepared candidates, abort, collection and adoption remain measured. The entire tracker binds every registration, status write, cleanup, set mutation and caller. The argument assumes standard collection/WeakRef intrinsics and the documented ordinary immutable JSON data domain, without reentrant accessors or comparator/coercion callbacks.

## delta-transaction-mode

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 1186:3, arm 1.

Only beginChange constructs Transaction, passing a new scope with replacement false. prepareReplace directly constructs its candidate and never constructs a Transaction. The replacement flag is assigned only at scope creation and never changes. Transaction.prepare therefore cannot take its replacement arm. Only the false branch arm of the nonreplacement test is exempt. Replacement preparation, ordinary edits, no-op revisions and preparation errors stay measured. The complete tracker binds both construction paths and all writes; the private Transaction and Scope are not exported.

## delta-replacement-current-revision

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 1248:9, arm 1.

replacementBase is called only by ensureOperations during synchronous prepareReplace. A fresh scope captures the current tracker revision, then is prepared without a callback, await or adoption between creation and this comparison. Its captured revision cannot differ there. Only the stale branch of that comparison is exempt. The separate stale candidate and competing draft checks remain measured. The complete tracker binds the method, sole caller, constructors and revision writes. The method and Scope are absent from the public Tracker interface; forged scopes and reflective calls to undeclared implementation methods are outside this proof. Root data must satisfy the documented ordinary immutable JSON contract and JavaScript intrinsics must be unchanged.

## delta-insertion-plan-spans

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 968:4, arm 1.

The private ArrayLayout insertionRuns planner emits half-open span-index intervals containing only insert spans. The tracker obtains plan and spans from the same cached layout with no structural write or callback between those reads and iteration. Every index in each emitted interval therefore addresses an insert span. Only the noninsert arm inside that interval is exempt. Base spans outside insertion intervals, multiple insert sources, structural edits and operation limits remain measured. Both whole modules bind the range producer, cache invalidation and all consumers. The layout instance and its spans do not escape the declared tracker API. The documented immutable ordinary JSON data contract, non-reentrant comparators/coercions and standard intrinsics are assumed.

Bound dependencies: [packages/core/src/json-changes/array-layout.ts](../packages/core/src/json-changes/array-layout.ts).

## delta-unordered-plan-permutation

Source: [packages/core/src/json-changes/array-layout.ts](../packages/core/src/json-changes/array-layout.ts).

Counters: branches at 325:3, arm 1.

This permutation test runs only after orderedRemovals returns undefined. For valid internally constructed base spans, lengths are positive integers and retained base indices are distinct and in range. Rejection by orderedRemovals therefore requires either a reversed span of length greater than one or a following base span starting at or before the preceding end. Either case places a later retained index before an earlier one. The retained sequence is not ascending, whereas sorted lists the same retained indices in ascending order. Their some-differs test must be true. Only that false arm is exempt. Ordered removals and actual permutations remain measured. The complete layout and tracker bind every span construction and mutation, sorting and deduplication. The layout is internal, has no package export and is owned by the tracker. Arbitrary malformed internal Span values, mutated retained roots and reentrant draft mutation/settlement from comparators or coercions are outside the documented domain.

Bound dependencies: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

## delta-readded-base-keys

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 998:3, arm 1.

The readded set has one insertion site: the object setter adds a key only after hasDeletion and Object.hasOwn of the unchanged node base both succeed. Deleting the key removes its readded entry; no other path adds an entry. The base is immutable by the documented ownership contract, and there is no callback or await between preparation and this check. Every readded key thus remains an own base key. Only the false arm in the readded-deletion loop is exempt. Inserted then deleted keys go through the separate deleted set and remain measured, as do real delete/reinsert operations. The complete tracker binds the insertion, deletion, unchanged base ownership and every caller. Ordinary enumerable JSON data properties and standard intrinsics are assumed.

## completions-private-cache-content

Source: [packages/ai/src/api/openai/completions-request.ts](../packages/ai/src/api/openai/completions-request.ts).

Counters: branches at 55:1, arm 1.

The cache marker is private and receives only newly converted messages before the request body escapes. System, developer, user and tool content is a string or native array. A converted assistant is retained only with nonempty text/array content or tool calls. An assistant with null content therefore has tool calls; transformMessages ensures that every such call has a later real or synthetic tool result before the next user/assistant boundary and at the transcript end. convertMessages makes every tool result a nonempty text string, using an explicit placeholder for empty or image-only results. During the reverse scan, that later result is cache-marked successfully and stops the scan before the null assistant. Neither the instruction lookup nor the reverse scan can pass null/undefined/nonarray content to markCache. Only the false array-check arm after the string case is exempt. Image-only user arrays can fail to supply a text marker and remain measured. All producer, grouping, placeholder and caller code is hash-bound. This argument covers ordinary declared transcript records and JSON arguments with standard collection intrinsics; changing getters, proxies and user-defined serialization callbacks are outside its scope.

Bound dependencies: [packages/ai/src/api/openai/completions-messages.ts](../packages/ai/src/api/openai/completions-messages.ts), [packages/ai/src/api/shared/transform-messages.ts](../packages/ai/src/api/shared/transform-messages.ts).

## completions-reasoning-detail-pairs

Source: [packages/ai/src/api/openai/completions.ts](../packages/ai/src/api/openai/completions.ts).

Counters: branches at 100:2, arm 1.

The outer merge condition admits only matching reasoning.text pairs or matching reasoning.summary pairs. If its inner text-pair condition is false, the already-admitted pair must be summary/summary, so the else-if summary condition cannot be false. No callback, await or discriminant write occurs between those checks; preceding string concatenation uses ordinary strings. The previous entry is a private spread copy. Only that contradictory false arm is exempt. Both detail types, encrypted entries, changing detail types and all actual merging remain measured. The complete merge and callers are source-bound; native data properties and standard primitives are assumed.

## oauth-native-request-target

Source: [packages/ai/src/auth/oauth/callback-server.ts](../packages/ai/src/auth/oauth/callback-server.ts).

Counters: branches at 45:22, arm 1.

The private callback handler is called only by the Node HTTP server created in this module. Its IncomingMessage is constructed by the native HTTP/1 parser, which provides a string request target before emitting the request event. An absent or invalid target is rejected by that parser instead of becoming a callback request. Neither the handler nor its caller changes request.url before reading it, and the server/request objects are not exposed to the application. The nullish route fallback therefore has no request produced by supported Node HTTP parsing. Only that arm is exempt. Wrong routes, methods, state, duplicate callbacks, provider errors, exchanges and server shutdown remain measured. The proof assumes the supported native Node server and unchanged HTTP/Object intrinsics; fabricated IncomingMessage objects are outside its scope.

## repaired-streaming-json-null-result

Source: [packages/ai/src/utils/json-parse.ts](../packages/ai/src/utils/json-parse.ts).

Counters: branches at 82:11, arm 1.

The third parser call runs only after partial-json rejects the original string. In the bound partial-json implementation, top-level objects and arrays return objects/arrays, quoted values return strings, literal/number paths return their native primitive, and no successful path returns undefined. A null result requires a leading null token or prefix, or a native JSON.parse result of null. repairJson changes only escapes and control characters within quoted strings; it cannot change the first non-whitespace token outside a string. Any repaired input that can return top-level null therefore already has that same leading null token/prefix in the original, for which the preceding partial-json call would return null rather than throw. The third-call nullish fallback is contradictory. Only that arm is exempt. First-call nullish partial results, repaired strings, malformed input and parser failures remain measured. The argument binds the complete repair code, dependency parser, options and package entry mapping, and assumes standard JSON/string intrinsics and unchanged module exports.

Bound dependencies: [node_modules/partial-json/dist/index.js](../node_modules/partial-json/dist/index.js), [node_modules/partial-json/dist/options.js](../node_modules/partial-json/dist/options.js), [node_modules/partial-json/package.json](../node_modules/partial-json/package.json).

## anthropic-final-block-variants

Source: [packages/ai/src/api/anthropic/messages.ts](../packages/ai/src/api/anthropic/messages.ts).

Counters: branches at 264:99, arm 1.

The content-block-stop handler obtains a nonempty private slot and tests its block for text, then thinking, then toolCall. The declared StreamingBlock and public AssistantMessage content union contain exactly those three variants, and slot creation constructs only those variants. With ordinary supported union values, failing the first two discriminants implies the third. No callback or await occurs between these else-if checks. Only the false third-variant arm is exempt. Unknown provider wire block kinds, missing slots and all three real block kinds remain measured. The complete slot creation/handler and public content union are hash-bound. Public edits that retain a declared variant are covered by the argument; setting an undeclared type or replacing shared class/intrinsic behavior is outside it.

Bound dependencies: [packages/ai/src/types.ts](../packages/ai/src/types.ts).

## completions-final-block-variants

Source: [packages/ai/src/api/openai/completions.ts](../packages/ai/src/api/openai/completions.ts).

Counters: branches at 357:4, arm 1.

The final content loop checks each block for text, then thinking, then toolCall. The declared public AssistantMessage content union and the local blocks array contain exactly those variants, so the final conditional cannot be false after the first two are false. No callback or await occurs between the else-if checks. Only the false third-variant arm is exempt. Public replacement with any declared content variant, partial mutation, empty streams, text, thinking and both tool-input forms remain measured. The complete producer/finalizer and public union are hash-bound. Undeclared discriminants supplied by bypassing the content contract and replaced class/intrinsic behavior are outside this proof.

Bound dependencies: [packages/ai/src/types.ts](../packages/ai/src/types.ts).

## anthropic-result-loop-discriminator

Source: [packages/ai/src/api/anthropic/request.ts](../packages/ai/src/api/anthropic/request.ts).

Counters: statements at 215:39; branches at 215:5, arm 0.

The first grouped-result iteration is entered by the enclosing switch only after the same ordinary message record has role toolResult. Every later iteration is entered only after the immediately preceding do-while condition verifies that the next in-range record has that role. Between either discriminator check and the repeated check at the top of the body there is no await, callback, array write or role write. The inner non-tool-result break and its branch therefore have no supported ordinary transcript input. Processing may call helpers or maps later in the body; the next iteration still rechecks the next record before entry. Both the break statement and its taken arm are exempt. Empty histories, adjacent and separated tool results, images, errors and neighboring roles remain measured. The complete loop and all its callers in this module are hash-bound. This proof assumes ordinary native transcript arrays and data properties with stable reads during synchronous checks; it does not cover proxies or accessors that change the role on consecutive reads.

## completions-result-loop-discriminator

Source: [packages/ai/src/api/openai/completions-messages.ts](../packages/ai/src/api/openai/completions-messages.ts).

Counters: statements at 262:39; branches at 262:5, arm 0.

The first grouped-result iteration is entered by the enclosing switch only after the same ordinary message record has role toolResult. Every later iteration is entered only after the immediately preceding do-while condition verifies that the next in-range record has that role. Between either discriminator check and the repeated check at the top of the body there is no await, callback, array write or role write. The inner non-tool-result break and its branch therefore have no supported ordinary transcript input. Processing may call helpers or maps later in the body; the next iteration still rechecks the next record before entry. Both the break statement and its taken arm are exempt. Empty histories, adjacent and separated tool results, images, errors and neighboring roles remain measured. The complete loop and all its callers in this module are hash-bound. This proof assumes ordinary native transcript arrays and data properties with stable reads during synchronous checks; it does not cover proxies or accessors that change the role on consecutive reads.

## retry-error-message-presence

Source: [packages/ai/src/utils/retry.ts](../packages/ai/src/utils/retry.ts).

Counters: branches at 156:23, arm 1.

retryAssistantCall reaches the scheduled-retry block only after isRetryableAssistantError returns true. That predicate requires a nonempty errorMessage before matching the built-in regular expressions. No await, user callback or message write occurs between the successful predicate and the repeated errorMessage read. Incrementing the local numeric attempt cannot change the response. The Unknown error fallback therefore cannot execute for an ordinary AssistantMessage record. Only that binary-expression arm is exempt. Missing and empty messages, terminal quota errors, ordinary transient errors, callback failures, cancellation and retry exhaustion remain measured. Both the predicate and the retry loop are in this hash-bound source. Public message mutation across awaits remains supported; changing getters, proxies or replaced RegExp intrinsics are outside the argument.

## memory-document-ownership

Source: [packages/durable/src/storage/memory.ts](../packages/durable/src/storage/memory.ts).

Counters: branches at 321:3, arm 0; statements at 321:36.

Every private document-row insertion calls claim for the same ID synchronously, and neither the document map nor claims map has a deletion or clear operation. Existing rows therefore always have a document claim. prepareCommit detaches and seals writes, then validates claims before preparing document actions. A create action whose ID already has a row is rejected by that earlier immutable-ID check, before prepareDocuments can inspect the row. There is no await or external callback between those checks. Applying previously prepared commits out of order can replace a row but still records its matching claim; it cannot break this implication. Only the later duplicate-row branch and its throw are exempt. Duplicate IDs, mixed record types, duplicate commands, atomic refusal and accepted-prefix receipts remain measured. The whole source binds all row and claim writes. The argument assumes ordinary supported record data and standard Map and object intrinsics.

## memory-live-document-bases

Source: [packages/durable/src/storage/memory.ts](../packages/durable/src/storage/memory.ts).

Counters: branches at 324:4, arm 0; statements at 324:19; branches at 647:2, arm 0; statements at 647:33.

Supported document creation requires a base; resolved copies also construct a base. Row insertion records that base at the same sequence as createdAt. Rewindable rows only append revisions, so every point at which such a row is alive includes its original base. Current-only rows may replace revisions with a new base, and clear revisions only while also setting retiredAt. Retired current reads return before materialization, and every historical read of a current-only row rejects before inspecting revisions. A readable row must therefore have a base. The same invariant means an existing nonretired row has a final revision when preparing a delta; a new creation cannot be a delta under the StorageWrite contract, and retired rows are refused earlier. Only the missing-final-revision arm and throw, and the missing-materialization-base arm and throw, are exempt. Version transitions and a stale prepared delta applied after a newer base can still fail the separate version check and stay measured. Out-of-order prepared application does not remove the original base from a rewindable row or make a retired current-only row readable. The complete source and document/write contracts are hash-bound. This proof assumes supported record variants, ordinary JSON data and standard intrinsics; it does not exempt corrupt persisted-data checks in other backends.

Bound dependencies: [packages/durable/src/types.ts](../packages/durable/src/types.ts).

## memory-write-variants

Source: [packages/durable/src/storage/memory.ts](../packages/durable/src/storage/memory.ts).

Counters: branches at 344:2, arm 7; statements at 407:29; statements at 408:4.

StorageWrite is a closed union of eight command variants. resolveCopies converts document.copy to document.create and retains only the other declared variants. The private row dispatcher handles all seven remaining type literals before its exhaustive never case. No supported resolved command can enter that default case. Only the switch default arm and its two statements are exempt. Every declared command, copy resolution, ownership refusal and publication remain measured. This proof binds both the dispatcher/resolver and the complete StorageWrite contract. Commands with an undeclared type supplied by bypassing the TypeScript contract are outside its scope; malformed serialized commands remain checked by their backend parsers.

Bound dependencies: [packages/durable/src/types.ts](../packages/durable/src/types.ts).

## anthropic-private-cache-content

Source: [packages/ai/src/api/anthropic/request.ts](../packages/ai/src/api/anthropic/request.ts).

Counters: branches at 238:114, arm 1; branches at 241:3, arm 1.

conversation constructs its output messages privately and applies the cache marker before returning them. Every user message it appends has either a string or a nonempty native array: filtered user content contributes only text and image blocks, while grouped tool results start with at least one tool_result and can append only text and images. Every appended system message has a nonempty locally created array containing only text, tool_addition and tool_removal blocks. The cache block is entered only for one of those user or system messages. Thus its nonstring content must be an array, and the last block must exist with one of the five allowed types. The nonarray arm and the disallowed-or-absent-final-block arm cannot execute. Only those two branch arms are exempt. Empty transcripts, filtered user content, assistant endings, text-only messages, image/tool blocks, tool changes and disabled caching remain measured. No caller receives these private output arrays before the checks. The whole constructor and every output write are hash-bound; the proof assumes supported transcript data and standard array and string intrinsics, without replaced collection methods.

## binary-reader-regular-file-kind

Source: [packages/durable/src/environments/node-files.ts](../packages/durable/src/environments/node-files.ts).

Counters: branches at 141:3, arm 0; statements at 141:27.

FileBytes is private and is constructed only by openBytes after openRegular has required handle.stat().isFile(). Its handle is private and never returned or replaced. FileBytes.info stats that same open native file, whose file kind cannot change when its pathname is renamed, replaced or unlinked. Concurrent close makes stat reject; it does not return a different file kind. Consequently describeFile always returns a file description on a successful stat, and the absent-description guard and throw cannot execute for this reader. Only those two counters are exempt; rejecting special files during acquisition, read errors, metadata, cancellation and closure stay measured. The complete file binds both construction and inspection. A native FileHandle probe verifies that renaming, replacing and unlinking the pathname retain the opened file's identity and kind. This argument assumes native regular-file semantics and unmodified Node filesystem intrinsics, not fabricated FileHandle or Stats objects.

## catalog-generation-timestamp

Source: [packages/ai/src/providers/all.ts](../packages/ai/src/providers/all.ts).

Counters: branches at 61:8, arm 0.

The generation timestamp reader parses the generatedAt string in its statically imported private JSON manifest. The current hash-bound manifest contains a valid ISO timestamp; no caller receives or mutates that manifest. Native Date.parse therefore returns a finite number, and the NaN branch cannot execute with this shipped data. The verifier parses the bound manifest and checks the value rather than accepting the source argument alone. Only the invalid-date arm is exempt; model catalog lookup and the returned generation date remain measured. A manifest or reader edit invalidates the proof, including an ordinary future catalog regeneration. Replacing Date.parse is outside this argument.

Bound dependencies: [packages/ai/src/providers/data/.manifest.json](../packages/ai/src/providers/data/.manifest.json).

## kimi-native-json-credential-errors

Source: [packages/ai/src/auth/oauth/kimi-coding.ts](../packages/ai/src/auth/oauth/kimi-coding.ts).

Counters: branches at 68:41, arm 1; branches at 120:82, arm 1.

The private OAuth credential decoder receives a native Response.json result, which oauthJson restricts to a JSON object or null. Such values have no accessors, functions, cycles, BigInts or executable toJSON hooks. Missing or invalid fields cause the decoder's explicit Error, while its remaining operations are native finite-number checks, arithmetic, object construction, Date.now and JSON.stringify on that parsed value. All possible decoder throws are Error instances with standard intrinsics, so its non-Error diagnostic arm is unreachable. Refresh serializes the same object-or-null result; native JSON.stringify always returns a nonempty string, including null and empty objects, so the empty-serialized-text suffix arm is also unreachable. Actual malformed token responses, denied refreshes and retries stay measured. These two arms are exempt only for the native HTTP response contract; replacing the global fetch with a nonconforming response object or replacing JSON/Date intrinsics is outside the proof.

Bound dependencies: [packages/ai/src/auth/oauth/device-http.ts](../packages/ai/src/auth/oauth/device-http.ts).

## delta-dense-ancestor-paths

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 907:2, arm 0; statements at 907:55; branches at 910:3, arm 0; statements at 911:4; statements at 912:4; branches at 914:2, arm 0; statements at 914:16.

coveredByRegion is private and both callers pass a successful locate(node) result during synchronous emit. Node parent indices are assigned only by nodeFor and never rewritten. locate recursively locates the parent, then records a new path by appending exactly one segment; a detached child returns undefined and is not passed to coveredByRegion. A successful descendant location therefore implies that every ancestor has a cached path which is strictly shorter and is an exact prefix. preparedPath is assigned only by locate and cleared only after emission, when close releases the scope. Neither caller nor the ancestor loop mutates these private paths or invokes user callbacks. Thus the absent-or-not-shorter parent guard, prefix-mismatch assignment and break, and subsequent nonmatching-parent guard cannot execute. Only those three branch arms and four statements are exempt. A dirty element outside a dense region is reachable and stays measured, including the distant-outlier regression. This argument binds the complete tracker, constructors, parent writes, path cache writes and both callers. It assumes the documented immutable acyclic JSON-tree input contract, ordinary enumerable data properties and standard JavaScript intrinsics; externally mutated revisions, accessors and forged private nodes are outside it.

## delta-preparation-control-flow

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 1122:1, arm 0; statements at 1122:21; branches at 1123:1, arm 1; statements at 1127:8; branches at 1272:2, arm 0; statements at 1272:41.

ensureOperations has one caller, prepareCandidate, with two construction paths. Transaction.prepare assigns an operations array, including an empty array for an unchanged draft, before calling it; the initial truthy-array check returns immediately. prepareReplace instead creates a fresh unreleased replacement scope, marks it prepared and calls prepareCandidate without invoking external code. Consequently reaching ensureOperations after the cached-array check requires an unsettled replacement scope. Its settled throw and nonreplacement emit arm cannot execute. Candidate is private and recorded in a private WeakMap only after its scope becomes prepared. adopt checks ownership, then consumed, aborted and stale states before its not-prepared guard. The only remaining declared status besides prepared is open, which no recorded Candidate can have. No await or external callback occurs between those checks. Only these three unreachable arms and their three statements are exempt. Normal changes, replacement preparation, unchanged candidates, aborted and stale candidates, ownership errors and adoption remain measured. The complete tracker, including every constructor, call site and status assignment, is hash-bound. This argument assumes standard native arrays, Maps, WeakMaps and JavaScript intrinsics.

## constant-watch-report

Source: [packages/core/src/state/watchable.ts](../packages/core/src/state/watchable.ts).

Counters: functions at 159:9.

The public constant factory returns a Watchable, whose watch operation exposes only a consumer WatchHandle. Constant.openWatch creates a Watch and attaches cancellation, but never stores it in a source or calls its producer operations. It cannot enqueue an update or failure. WatchQueue calls its report callback only after delivering a pending update to a failing listener; a constant watch never has a pending context, so start only drains an empty queue. Stop and abort clear the reporter without calling it. The constant's empty reporter therefore has no supported caller. Only that function counter is exempt; constant values, watch construction, starting, stopping, cancellation and listener errors on real changing sources stay measured. The proof binds the factory, consumer and producer definitions and public re-exports. Acquiring the concrete Watch implementation and manually publishing into a constant's consumer handle is outside the constant-watch protocol, as are replaced prototypes or built-ins.

Bound dependencies: [packages/core/src/watch.ts](../packages/core/src/watch.ts), [packages/core/src/state/index.ts](../packages/core/src/state/index.ts), [packages/core/package.json](../packages/core/package.json).

## store-export-native-return

Source: [packages/core/src/store/export.ts](../packages/core/src/store/export.ts).

Counters: functions at 74:47.

StoreExport is internal. Its two construction sites use the built-in ObjectsStore returned by openStore: store.export and exportHostData. The private iterator is always the native parts async generator. Returning before its first next completes without executing the body. Returning at a yield executes only its finally release. That release is provided by ObjectsStore.take and only deletes a private Set entry and resolves a native promise, so it is idempotent and cannot throw under standard JavaScript intrinsics. A return queued while next is pending is a separate async-generator request: an earlier read or conversion failure rejects next, closes the generator and leaves the queued return successful. A pending read that never settles cannot reject that return either. Thus the return promise's catch callback cannot execute for this implementation. Read failures and cancellation remain measured. The proof binds the generator, release implementation, both construction sites and public export lists. Replacing internal Store methods, a nonconforming object cast to ObjectsStore, or replaced generator intrinsics is outside this argument. A native-generator queue probe verifies the next-failure/return ordering.

Bound dependencies: [packages/core/src/store/store.ts](../packages/core/src/store/store.ts), [packages/core/src/store/host-data.ts](../packages/core/src/store/host-data.ts), [packages/core/src/store/index.ts](../packages/core/src/store/index.ts), [packages/core/package.json](../packages/core/package.json).

## document-initial-commit-detach

Source: [packages/durable/src/session/session.ts](../packages/durable/src/session/session.ts).

Counters: functions at 970:24.

The private document attachment has two callers. One constructs a Watch; the other constructs a GuardedObserver. Both constructors only store their inputs and initialize private fields; neither invokes a callback or exposes the new observer. After construction, followCommits synchronously checks Session health, adds a listener to a private Set and returns its remover. No await, user callback or publication occurs before that remover replaces offCommit. An exception from construction or registration exits before detach can be called. Cancellation is attached only after the document attachment returns. The package exposes Session through its factories rather than exporting SessionImpl, and the sole runtime subclass, RuntimeImpl, does not override followCommits. Thus the initial empty offCommit function has no supported caller. Only its function counter is exempt. The separate initial offClose callback is reachable during close registration and remains measured, together with normal detachment, shutdown and cancellation. Replacing instance methods or prototypes to invoke the listener during registration is outside this argument.

Bound dependencies: [packages/durable/src/session/observer.ts](../packages/durable/src/session/observer.ts), [packages/core/src/watch.ts](../packages/core/src/watch.ts), [packages/durable/src/runtime.ts](../packages/durable/src/runtime.ts), [packages/durable/src/index.ts](../packages/durable/src/index.ts).

## json-parser-native-error

Source: [packages/ai/src/utils/json-parse.ts](../packages/ai/src/utils/json-parse.ts).

Counters: branches at 69:22, arm 1.

For the supported string input and standard JavaScript intrinsics, the guarded call chain consists of JSON.parse, string operations in repairJson, and an explicit new Error for a non-object result. There is no reviver or user callback. JSON.parse failures are Error instances in the current realm, and the explicit domain error is also an Error. Consequently the non-Error diagnostic arm cannot execute. Invalid JSON, repaired JSON, rejected scalars and their diagnostics remain measured. Replacing built-in parsing functions or supplying non-string objects is outside this argument.

## proxy-url-native-error

Source: [packages/ai/src/utils/node-http-proxy.ts](../packages/ai/src/utils/node-http-proxy.ts).

Counters: branches at 63:50, arm 1.

The try block contains only the native URL constructor applied to the selected proxy string. For supported string settings and standard JavaScript intrinsics, a rejected URL throws an Error instance in the current realm. No callback or custom coercion is involved. Only the non-Error diagnostic arm is exempt; invalid proxy strings, target parsing, exclusions and protocol refusals remain measured. A replacement global URL constructor or an object supplied in place of a string is outside this argument.

## faux-deferred-submission-options

Source: [packages/ai/src/providers/faux.ts](../packages/ai/src/providers/faux.ts).

Counters: branches at 435:91, arm 1.

The private deferred Map has one insertion site, inside if(settings?.deferred). Entering that branch requires non-nullish settings, which are stored unchanged in the entry's options field. No code deletes or replaces that field, and the entry and Map are not exposed. A successful Map lookup in fetchDeferred therefore always has options. The empty-object nullish fallback cannot execute. Missing handles, cancellation, pending polls and repeated final fetches remain measured.

## delta-primary-write-promotion

Source: [packages/core/src/json-changes/tracker.ts](../packages/core/src/json-changes/tracker.ts).

Counters: branches at 208:2, arm 1.

The private write helper has two callers: the object Proxy setter rejects symbol keys, and appendText converts its key with String before calling. Its key is therefore always a string. Entering the map-promotion else arm requires writes to be absent and the preceding undefined-or-equal primary-key condition to be false. The primary key must already be defined and different. No callback runs between that predicate and the inner check, so the inner undefined arm cannot execute. All writes, deletions and map promotion stay measured.

## thread-cache-first-key

Source: [packages/ai/src/api/anthropic/threads.ts](../packages/ai/src/api/anthropic/threads.ts).

Counters: branches at 30:2, arm 1.

The private checkpoint Map is checked for size greater than 10000 immediately before reading its first key. There is no await or user callback between that check and keys().next(). With native Map iteration, a nonempty map cannot report done on its first entry. Only that empty-iterator branch arm is exempt; eviction, thread reuse and cleanup remain measured.

## socket-terminal-state

Source: [packages/ai/src/api/openai/codex-websocket.ts](../packages/ai/src/api/openai/codex-websocket.ts).

Counters: branches at 394:2, arm 0; statements at 394:17.

The private frame iterator exits its loop only after stopped becomes true. The message handler sets stopped together with terminal=true or with an Error in failure. The error and abort handlers set failure, and the close handler supplies failure whenever terminal is false. None clears terminal or failure. After the loop, a failure is thrown before the terminal guard. Thus a normal fallthrough always has terminal=true. A consumer return or throw exits through finally instead of reaching this guard. Only the impossible throw and its branch arm are exempt; protocol errors, cancellation and terminal frames remain measured.

## codex-account-token-split

Source: [packages/ai/src/api/openai/codex-protocol.ts](../packages/ai/src/api/openai/codex-protocol.ts).

Counters: branches at 148:41, arm 1.

For string tokens and standard JavaScript intrinsics, split('.') returns an array of strings. The function rejects arrays whose length is not three before reading index one. The middle string can be empty but cannot be nullish, so the empty-string nullish fallback cannot execute. Malformed and blank token payloads still execute their parser and rejection paths.

## codex-credential-token-split

Source: [packages/ai/src/auth/oauth/openai-codex.ts](../packages/ai/src/auth/oauth/openai-codex.ts).

Counters: branches at 46:44, arm 1.

For string access tokens and standard JavaScript intrinsics, split('.') produces an array of strings. Credential decoding reads index one only inside the length-equals-three branch. The middle string therefore exists, including when empty, and its nullish fallback cannot execute. Token parsing, rejected credentials and provider response failures remain measured.

## refresh-loop-error

Source: [packages/ai/src/auth/oauth/kimi-coding.ts](../packages/ai/src/auth/oauth/kimi-coding.ts).

Counters: branches at 122:7, arm 1.

The private refresh loop has exactly four attempts. Every continuation stores an Error in last. The last attempt can leave the loop only through its catch, which also stores an Error; the retry-status continuation explicitly requires an earlier attempt. Every other last-attempt path returns or throws. With standard Error construction, last cannot be nullish at the final throw. Only that fallback arm is exempt; request, retry, cancellation and terminal errors remain measured.

## delta-private-dispatch

Source: [packages/core/src/json-changes/diff.ts](../packages/core/src/json-changes/diff.ts).

Counters: statements at 381:3; branches at 379:1, arm 0.

diffRevisions returns a root replacement before entering the operation-cost loop. Recursive edits have nonempty paths, so no later operation can be a root replacement. The cost helper and operation list are private and are not exposed to callers. Its root-replacement case preserves exhaustive handling of the Op union, but no caller can dispatch that case.

## import-transaction-adapter

Source: [packages/core/src/store/import.ts](../packages/core/src/store/import.ts).

Counters: functions at 43:17; functions at 44:27; functions at 45:34; functions at 47:27; functions at 49:21; statements at 43:17; statements at 44:27; statements at 45:34; statements at 47:27; statements at 50:3.

The private adapter is passed only to applyStoreSchema. That function calls get and applySqliteMigrations. Migrations calls only transaction on this adapter; its callback receives the original executor. No caller can obtain the adapter. Its exec, run, runCounted, all and close methods therefore have no call path.

Bound dependencies: [packages/core/src/store/schema.ts](../packages/core/src/store/schema.ts), [packages/core/src/sqlite/migrations.ts](../packages/core/src/sqlite/migrations.ts), [packages/core/src/sqlite/index.ts](../packages/core/src/sqlite/index.ts).

## streaming-json-private-root

Source: [packages/ai/src/utils/streaming-json.ts](../packages/ai/src/utils/streaming-json.ts).

Counters: branches at 111:20, arm 1; branches at 117:35, arm 1; branches at 266:1, arm 0; statements at 266:31.

The private level stack starts with a root location. Nested levels are created while a parent exists and therefore have a field, item or absent location. A completed root stops append before another root can begin. Thus the outer level projects to root, a parentless location request can only start an absent root, and the private put helper receives only field or item locations. Its root return is retained for the broad Location type but has no caller. The argument covers malformed text as well as valid JSON; no internal stack or helper is exposed.

## json-control-character

Source: [packages/ai/src/utils/json-parse.ts](../packages/ai/src/utils/json-parse.ts).

Counters: branches at 17:16, arm 1.

For supported string inputs, the only caller of the private escapeControl helper passes an indexed string code unit from the bounded repairJson loop, after codePointAt(0) has identified a control character between 0 and 31. That nonempty one-unit string cannot produce an undefined code point with standard JavaScript intrinsics. The helper is not exported and has no other caller. Its nullish 0000 fallback therefore cannot execute.

## response-id-splits

Source: [packages/ai/src/api/openai/responses-shared.ts](../packages/ai/src/api/openai/responses-shared.ts).

Counters: branches at 179:9, arm 0; branches at 179:20, arm 0; branches at 305:13, arm 0; branches at 345:14, arm 1.

For supported string IDs and standard JavaScript intrinsics, split with the nonempty separator | always returns at least one string, even for an empty ID. The two first-element destructuring defaults and first-element nullish fallback therefore cannot execute. The second-element default is reached only after includes(|) succeeds, which guarantees a second string. The helper source and the string-ID contracts are hash-bound together. Blank strings remain measured; falsy-string fallbacks elsewhere remain measured.

Bound dependencies: [packages/ai/src/types.ts](../packages/ai/src/types.ts).

## read-index-distinct-equality-columns

Source: [packages/core/src/store/read-index.ts](../packages/core/src/store/read-index.ts).

Counters: branches at 54:86, arm 1.

ReadPlan builds its equality entries from a private native Map keyed by primitive column-name strings. It copies that Map into the readonly equalities array. ReadIndex copies the entries again before native Array.sort. Distinct Map keys cannot compare equal as strings. The comparator therefore returns -1 or 1 for every pair of different entries; only its final zero arm is unreachable. Equal query operands, repeated conditions, both lexical directions, empty equality lists and the bounded tuple fallback remain measured. Complete source hashes bind construction and sorting. This assumes standard native Map and Array.sort behavior and unmodified readonly query-plan metadata; fabricated plans and replaced built-ins are outside the proof.

Bound dependencies: [packages/core/src/store/read-plan.ts](../packages/core/src/store/read-plan.ts).
