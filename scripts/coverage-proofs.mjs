import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

export const coverageProofs = [
	{
		id: "transcript-covered-gap-split-boundary",
		file: "packages/durable/src/conversations/transcript.ts",
		sha256: "8e02af246658dba5c2153bf5106b1093dd39b51dba40a68034c964a18024421c",
		reason:
			"The split operates on stable conversation snapshots and pages honoring their entry query. A nonempty merge contributes an entry strictly after its before boundary. A nonempty earlier page either uses minus infinity as its lower bound or uses its first entry minus one. A nonempty gap page contains an entry strictly after the captured gap's lower bound. In all three cases that entry is added to, or already retained in, the private row collection; rows are never removed. Therefore find(row.id > after) succeeds. Empty merges have through equal to after, so they cannot enter the split. Empty earlier pages use minus infinity, which cannot exceed a finite gap boundary. The remaining case is an empty response for a captured gap (A, B). Suppose no retained row exceeds A: by monotonic row retention, none has done so since that request began. At capture, no other gap's integer interior crosses A beyond the last retained row. Later coverage only shrinks existing gaps or creates gaps outside previous bounds. A prepended gap ends at a retained row (at most A), or at the previous lower bound plus one (at most A plus one); an appended gap starts at the previous upper bound (at least A). None can introduce a gap with lower < A and upper > A + 1. But precisely those inequalities are necessary to enter the split with after A. Thus that empty response cannot reach this fallback either, including when requests finish out of order. Only the nullish fallback branch at this split is excluded. Empty windows, sparse IDs, actual gap splitting, failed loads, paging, overlapping requests and delayed responses remain measured. The complete accumulator, view producer and entry/page types are hash-bound. The proof requires ordinary stable records, finite ordered entry IDs and query-respecting loader results; changing getters, mutation of previously supplied records, replaced collection methods and out-of-range adapter results are outside its scope. Bounded search is supporting evidence, not the proof.",
		counters: [
			{
				metric: "branches",
				name: "transcript-covered-gap-split-boundary:34",
				start: {
					line: 130,
					column: 19,
				},
				end: {
					line: 130,
					column: null,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/conversations/views.ts",
				sha256: "0251bbae82226bb3bbd91eaa6a296c6eedfb299f25f8972ab57db5006cccc6fc",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
		],
	},
	{
		id: "shell-private-serialized-write-admission",
		file: "packages/durable/src/environments/node-shell.ts",
		sha256: "53be27da0d08a5cbd172802880a459d471282352604bdec318ba608b7014b101",
		dependencies: [
			{
				file: "packages/durable/src/environments/node.ts",
				sha256: "d9049d22b5026ee306db22f409781b802841d2fb8605abb207e10bac3175c90a",
			},
		],
		reason:
			"The lexical write helper has only two callers, both inside retain. One follows an explicit spill-defined test; the other follows successful creation and assignment of the native WriteStream before iterating the accumulated prefix. No code resets spill. Thus stream is defined at every write entry. retain is serialized by one promise queue and rejects known output errors before reaching either caller. Native createWriteStream receives no custom fs implementation, and the stream does not escape. An open or write error rejects the awaited write callback, so that retain exits before another prefix write. Its queue catch records outputError, and the next retain returns at its own error guard. File-close errors occur only after finish has awaited the complete retention queue. There is no remaining native error source that can set outputError between two successful writes in one retain. Only this helper's early return and its true if arm are excluded. Native open failures, callback failures, device-write failures, partial saved output, subsequent-command usability, cancellation, thresholds and close errors stay measured. The complete shell module and Node environment bind creation, stream ownership, both callers, the queue and finalization. This proof assumes standard Node filesystem streams and built-ins. Replacing stream methods, injecting unrelated error events or replacing the node:fs module is outside the exclusion argument; boundary fault-injection tests remain separate evidence.",
		counters: [
			{
				metric: "statements",
				name: "statements 120",
				start: {
					line: 257,
					column: 44,
				},
				end: {
					line: 257,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "branches 35 arm 0",
				start: {
					line: 257,
					column: 3,
				},
				end: {
					line: 257,
					column: null,
				},
				arm: 0,
			},
		],
	},
	{
		id: "tool-private-park-cancellation-mark",
		file: "packages/durable/src/agents/tool-execution.ts",
		sha256: "9e3458e1997efafe3f0460e28ea70576e92d9e5e0c1a5ae4ace3f6641f109093",
		reason:
			"storePark reaches its cleanup read only after the invocation signal or the runtime close signal is aborted. The scheduler has three native controller-abort sites. Shutdown join runs after session.close synchronously marks the session closing, so its cleanup getTask read is rejected by readOnLine.assertUsable before this condition. Invocation end sets run.ended before aborting its controller, so #read rejects before this condition. The remaining abort site follows publication of the task's durable abortRequested mark; public task transactions cannot clear that mark or remove a live task, and all subsequent native task-state writes preserve it. Thus if the cleanup read actually returns, its current task has abortRequested true. Only the false arm of this condition is excluded; normal cancellation, external-job cleanup, refused park writes and close/recovery behavior remain measured. The whole tool, scheduler, session, transaction, public types and runtime modules bind every signal producer, read gate and task-record writer. Direct internal setTask calls, forged runtimes, external writes that violate the storage's single-writer contract and replaced signal implementations are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "tool-private-park-cancellation-mark:120",
				start: {
					line: 779,
					column: 2,
				},
				end: {
					line: 780,
					column: null,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/tasks/scheduler.ts",
				sha256: "dbd2ff6f2608c0f952d3a162a67d656832e4cb288403193cc10eb1b83faaa5cc",
			},
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/session/transaction.ts",
				sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
			{
				file: "packages/durable/src/runtime-types.ts",
				sha256: "7bc5e7a821477170a04d0e4127bd8fe2ce79ffe829970a123ce5a5f641a19d33",
			},
			{
				file: "packages/durable/src/runtime.ts",
				sha256: "13b7ca5947fcb995e7f5d9d7a3db824d36979dbf608ef3a55e79559be7d6ff49",
			},
		],
	},
	{
		id: "scheduler-private-drain-exit",
		file: "packages/durable/src/tasks/scheduler.ts",
		sha256: "dbd2ff6f2608c0f952d3a162a67d656832e4cb288403193cc10eb1b83faaa5cc",
		reason:
			"The private drain loop tests dirty && enabled && !closing on every iteration. Normal exit means that conjunction is false. Its synchronous finally block changes only draining before testing the identical conjunction; there is no await or application callback between those two tests. The other exit is the catch path. It calls the native SessionImpl.fail, which records failure and synchronously calls close; close synchronously notifies the scheduler's installed close listener, whose #seal sets closing true. An already failed session was closed in that earlier fail call. Line.fail only writes private bookkeeping and has no callback. Application report and registry-unsubscribe callbacks run after closing has been set. RuntimeImpl does not override fail or close. Thus neither supported exit can reach the final kick statement. Only that final true arm and statement are excluded. Concurrent wakeups during reserve, pause/resume, storage failures, publication failures and shutdown remain measured. Complete scheduler, session, line and runtime hashes bind the loop and failure-close path; replacing the internal session implementation is outside this proof.",
		counters: [
			{
				metric: "statements",
				name: "scheduler-private-drain-exit:664",
				start: {
					line: 993,
					column: 55,
				},
				end: {
					line: 993,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "scheduler-private-drain-exit:218",
				start: {
					line: 993,
					column: 3,
				},
				end: {
					line: 993,
					column: null,
				},
				arm: 0,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/session/mutation-queue.ts",
				sha256: "79fa80067ab4f32245b1e1d4a2a447ef80bd254cd18b6c602816166db5e060b2",
			},
			{
				file: "packages/durable/src/runtime.ts",
				sha256: "13b7ca5947fcb995e7f5d9d7a3db824d36979dbf608ef3a55e79559be7d6ff49",
			},
		],
	},
	{
		id: "shell-native-nonempty-output",
		file: "packages/durable/src/environments/node-shell.ts",
		sha256: "53be27da0d08a5cbd172802880a459d471282352604bdec318ba608b7014b101",
		reason:
			"retain is private and receives only Buffer chunks from the native child's non-object-mode stdout/stderr data events. The implementation does not set an encoding, replace those streams or call receive with a synthetic chunk. Native Readable streams do not deliver a zero-byte buffer as consumable data; pushing an empty buffer adds nothing to the readable queue (https://nodejs.org/api/stream.html#readablepush). The read check in this proof verifies that empty pushes add no data while a following nonempty buffer remains readable. Consequently the false arm of chunk.length in retain cannot execute through the native producer. Only that arm is excluded. Empty process output, newline accounting, split output, spill writes and native process failure remain measured. The whole shell module binds both data listeners and every receive/retain call. Fabricated data events, object-mode streams and a patched child_process implementation are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "shell-native-nonempty-output:41",
				start: {
					line: 266,
					column: 3,
				},
				end: {
					line: 266,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "shell-native-exit-outcome",
		file: "packages/durable/src/environments/node-shell.ts",
		sha256: "53be27da0d08a5cbd172802880a459d471282352604bdec318ba608b7014b101",
		reason:
			"Node ChildProcess exit events always provide a non-null exit code or a non-null signal. The shell exit listener uses the code directly when it is non-null; otherwise the signal is necessarily present. Failed spawning is handled by the separate error listener, not a fabricated exit event with two null fields. Only the zero-code fallback for an exit with neither value is excluded. Successful exit codes, signal termination, spawn errors, output draining, timeout and cancellation remain measured. This binds the complete native shell implementation and assumes Node's documented ChildProcess event contract (https://nodejs.org/api/child_process.html#event-exit). Fabricated events and a replaced child_process implementation are outside the proof.",
		counters: [
			{
				metric: "branches",
				name: "shell-native-exit-outcome:72",
				start: {
					line: 366,
					column: 23,
				},
				end: {
					line: 366,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "shell-native-locator-pid",
		file: "packages/durable/src/environments/node-shell.ts",
		sha256: "53be27da0d08a5cbd172802880a459d471282352604bdec318ba608b7014b101",
		reason:
			"The five-second shell-locator timeout can run only for a successfully spawned locator with a numeric PID. Native spawn assigns the PID before returning on success. When spawning fails without a PID, Node queues its error notification for the next-tick queue, and this listener clears the timeout. The next-tick queue drains before timers, including when synchronous work delays the event loop. ChildProcess does not clear a successful PID on exit; the close listener also clears this timeout. Thus the undefined-PID arm of this locator timer cannot execute under native spawn/timer semantics. Only that arm is excluded, not the public terminate helper's missing-PID protection. Failed spawns, a hanging locator, normal locator exit and timeout termination remain measured. The complete shell module binds timer creation and both cancellation handlers. Replaced timers, fabricated process events and a patched child_process implementation are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "shell-native-locator-pid:12",
				start: {
					line: 86,
					column: 3,
				},
				end: {
					line: 86,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "scheduler-private-sleeping-membership",
		file: "packages/durable/src/tasks/scheduler.ts",
		sha256: "dbd2ff6f2608c0f952d3a162a67d656832e4cb288403193cc10eb1b83faaa5cc",
		reason:
			"The private sleeping Set starts empty. Its only insertion is #track after OwnershipTree.track has installed that same nonterminal sleeping task in the live Map. Tracking a terminal task removes it from both; tracking another nonterminal status removes the sleeping entry. OwnershipTree removes live records only in track for terminal records. Its pruning affects ancestry metadata, not nonterminal live records. The registry publication callback reads this Set synchronously; no application callback runs between the terminal live deletion and the matching sleeping deletion, or between insertion and the completed tracking step. Consequently every iterated sleeping ID has a live record, and only the missing-task guard arm is excluded. Sleep, wake, registry changes, terminal publication and restart remain measured. Both complete modules bind all membership mutations and tree coordination. Direct use or mutation of internal maps and replacement of native Map or Set operations are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "scheduler-private-sleeping-membership:37",
				start: {
					line: 387,
					column: 4,
				},
				end: {
					line: 387,
					column: null,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/tasks/ownership.ts",
				sha256: "2ccbd2f05803e9e87d75efdc22165e115ce7d751acde312ab7895bb37a02a8d8",
			},
		],
	},
	{
		id: "scheduler-private-current-invocation-end",
		file: "packages/durable/src/tasks/scheduler.ts",
		sha256: "dbd2ff6f2608c0f952d3a162a67d656832e4cb288403193cc10eb1b83faaa5cc",
		reason:
			"An invocation enters the private runs Map when reserved. Reservations skip IDs already in that Map. If reservation fails, its newly created, not-yet-started invocations are removed and finished without ever being passed to #start or #end. For started invocations the only removal is #end itself, which first returns for an already ended invocation and then sets ended before deleting the Map entry. No application callback or await occurs between that ended check, assignment and Map identity check. A second #end therefore returns at its first guard; a first #end always owns its current Map entry. Only the unequal-identity arm is excluded. Failed reservations, concurrent task commits, abort, phase handover, shutdown and duplicate completion remain measured. The whole scheduler hash binds every runs Map write and every #end caller. Fabricated invocations, direct private calls and replaced native Map operations are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "scheduler-private-current-invocation-end:304",
				start: {
					line: 1416,
					column: 2,
				},
				end: {
					line: 1419,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "applier-private-validated-key-columns",
		file: "packages/core/src/store/applier.ts",
		sha256: "8910bb01e9aeae43eab3db9cebfac13c87532888b26ddeb4568d04c27d5085d0",
		reason:
			"A stored table key is validated as distinct, nonoptional str or int columns before the table write is admitted. Native declaration construction applies the same column restrictions. Later rename edits preserve each column type and rename the corresponding key; drop edits reject key columns; add edits cannot replace existing names; json edits require an already-json column and cannot turn a key into JSON. Catalog reads restore those admitted definitions. Thus keyValues cannot see a JSON key column through a conforming Store. Only that ternary arm is excluded. Missing or invalid supplied key values, invalid table declarations, JSON non-key columns, renames, migration and replay remain measured. The proof binds validation, native declaration construction, catalog reads and every schema edit. Altering readonly admitted records, modifying the private catalog out of band or a custom backend returning fabricated metadata are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "applier-private-validated-key-columns:47",
				start: {
					line: 215,
					column: 30,
				},
				end: {
					line: 215,
					column: 76,
				},
				arm: 0,
			},
		],
		dependencies: [
			{
				file: "packages/core/src/store/table-writes.ts",
				sha256: "e65d072812507dc24d735c30be40e0d31dc672414a2241be1cc2850fb9169e09",
			},
			{
				file: "packages/core/src/store/catalog.ts",
				sha256: "ec750e7c9a97083bad622ba8974051a7b380b706c8c1c1619395955944b0833e",
			},
			{
				file: "packages/core/src/store/column-set.ts",
				sha256: "6d03dc86166fb4056996a019889d516b0618cd771084693b6f67a33dd1ce3c45",
			},
			{
				file: "packages/core/src/store/table.ts",
				sha256: "5abaffda514c17acb8197b83f5c1a6ac94de201c11de5553051cd1700f806dbd",
			},
		],
	},
	{
		id: "applier-native-host-name-errors",
		file: "packages/core/src/store/applier.ts",
		sha256: "8910bb01e9aeae43eab3db9cebfac13c87532888b26ddeb4568d04c27d5085d0",
		reason:
			"This catch encloses only checkName(column.host, label). The admitted host field is a primitive string. checkName validates it with a native regular expression and explicitly throws new Error on failure; its error message stringifies that string and has no application callbacks. Every caught value is therefore an Error. Only the non-Error String fallback is excluded. Invalid host names and host-column shapes remain measured. Both complete modules bind the call and validator. Fabricated non-string host objects with throwing getters or toJSON, and replaced native validation or JSON methods, are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "applier-native-host-name-errors:24",
				start: {
					line: 162,
					column: 25,
				},
				end: {
					line: 162,
					column: 79,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/core/src/contracts/names.ts",
				sha256: "5db6fc219ff6bc77d68ade46a9f243ff2ca09e807141b30ee9c557b85b92a855",
			},
		],
	},
	{
		id: "read-plan-validated-inner-match",
		file: "packages/core/src/store/read-plan.ts",
		sha256: "1a4253cb964c66841392c32aa519b5aac657f40e9261dd8693abd44dbad6783a",
		reason:
			"The private existsUses helper calls checkMatch before looking up each matched inner column. checkMatch accepts only a nonempty match whose length fits a leading key or index prefix and contains every distinct name in that prefix. ColumnSet constructs its key and indexes with orderColumns and indexColumns, which reject duplicate and absent column names and copies each validated order. Equal match and prefix lengths therefore leave no unmatched or extra name: every inner key is present in byName. The missing-inner-column arm cannot run for an intact declaration. The enclosing column can still be missing and its error arm stays measured. Invalid query matches, invalid declarations, missing outer columns, incompatible types and unserved sets remain measured. Hashes bind declaration construction and both checks. Mutating readonly declaration maps or fabricating internal Bound metadata is outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "read-plan-validated-inner-match:47",
				start: {
					line: 488,
					column: 59,
				},
				end: {
					line: 488,
					column: 97,
				},
				arm: 0,
			},
		],
		dependencies: [
			{
				file: "packages/core/src/store/expression.ts",
				sha256: "3eb8ee8e6c160a4dddda164aac32db3bafdfe9e59b274b3d411dc591986649bd",
			},
			{
				file: "packages/core/src/store/column-set.ts",
				sha256: "6d03dc86166fb4056996a019889d516b0618cd771084693b6f67a33dd1ce3c45",
			},
			{
				file: "packages/core/src/store/table.ts",
				sha256: "5abaffda514c17acb8197b83f5c1a6ac94de201c11de5553051cd1700f806dbd",
			},
		],
	},
	{
		id: "tool-private-running-start-time",
		file: "packages/durable/src/agents/tool-execution.ts",
		sha256: "9e3458e1997efafe3f0460e28ea70576e92d9e5e0c1a5ae4ace3f6641f109093",
		reason:
			"The tool settlement helper executes through the scheduler gated commit, which requires a running task. Transaction stageTask preserves an existing startedAt or assigns the host clock whenever it stages running state. Scheduler open first converts recovered running tasks to pending, and reserve stages pending or woken work as running before invocation. A task already running in that scheduler was staged through the same rule. The public Tx does not expose replacement of task records. Thus a successful tool settlement always sees a defined startedAt and assigns durationMs before creating a nested result; summary is private and receives that result immediately without an external callback or await. Only the missing-start-time branch in settle and the missing-duration arm in that summary are excluded. Detached cards, restored checkpoints, error results, aborts, progress, normal timing and missing stored receipts remain measured. A host clock must return its documented numeric result; fabricated task runtimes, direct private phase calls and backend mutation outside Session ownership are outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "tool-private-running-start-time:168",
				start: {
					line: 971,
					column: 2,
				},
				end: {
					line: 971,
					column: null,
				},
				arm: 1,
			},
			{
				metric: "branches",
				name: "tool-private-running-start-time:206",
				start: {
					line: 1155,
					column: 6,
				},
				end: {
					line: 1155,
					column: null,
				},
				arm: 0,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/tasks/scheduler.ts",
				sha256: "dbd2ff6f2608c0f952d3a162a67d656832e4cb288403193cc10eb1b83faaa5cc",
			},
			{
				file: "packages/durable/src/session/transaction.ts",
				sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
			},
			{
				file: "packages/durable/src/conversations/live-progress.ts",
				sha256: "86912fcabb536a0452bce9fcbe3a8046a9dca103f4094aebbc5de57ccd727ce7",
			},
		],
	},
	{
		id: "transaction-private-document-acquisition",
		file: "packages/durable/src/session/transaction.ts",
		sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
		reason:
			"The private latest map receives document edits only from fork-copy planning, doc and retireDoc. A fork copy has target kind copy and may have no acquisition. Every ordinary doc edit installs an acquisition promise synchronously after insertion; its async acquire helper cannot run an external continuation before that assignment. Repeated doc calls therefore take the acquisition branch. retireDoc sets retire true, which bypasses this block entirely. No runtime path deletes or clears an acquisition promise. Consequently a nonretiring previous edit without an acquisition always has a copy target; the opposite arm of the copy test cannot execute. Only that arm is excluded. Fork acquisition, repeated/concurrent access, retirement/recreation, rejected acquisition and settled transactions remain measured. The complete module binds every map insertion and every edit-field assignment; reflective private mutation or replacing native Promise/Map operations is outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "transaction-private-document-acquisition:57",
				start: {
					line: 431,
					column: 4,
				},
				end: {
					line: 434,
					column: null,
				},
				arm: 1,
			},
		],
		dependencies: [],
	},
	{
		id: "generation-private-nonempty-history",
		file: "packages/durable/src/agents/generation-task.ts",
		sha256: "c00dc33abc8319ffa5690da0d63a40249adb8ba48dd3e54f730247469c8d72f9",
		reason:
			"Generation prepare returns failNothingToAnswer unless its captured context contains a user or tool-result message. That context is derived from an existing visible entry. Entries are append-only through the Session/Tx API: there is no entry deletion, and head resets and forks retain their visible prefix. After any awaits, tx.latestEntryId therefore still has a visible entry in this same conversation. Additional system entries can only supply a later cutoff. The missing-cutoff throw and its true arm cannot execute with a conforming Storage owned by this Session. Only those two counters are excluded. Empty conversations, missing models, missing user input, prompt changes, compaction, fork ancestry and real storage failures remain measured. Hashes bind the producer, immutable entry contract, mutation path and guarded reads. A custom Storage that deletes previously visible committed entries, direct private phase calls or mutation outside Session ownership is outside this proof.",
		counters: [
			{
				metric: "statements",
				name: "generation-private-nonempty-history:46",
				start: {
					line: 191,
					column: 30,
				},
				end: {
					line: 191,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "generation-private-nonempty-history:17",
				start: {
					line: 191,
					column: 4,
				},
				end: {
					line: 191,
					column: null,
				},
				arm: 0,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/agents/model-context.ts",
				sha256: "5b0db435eee903db104ee7f64bde4d3e4a68f00cf75424c7b36033aab1c7fd1e",
			},
			{
				file: "packages/durable/src/session/transaction.ts",
				sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
			},
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/session/keys.ts",
				sha256: "319683209fc513b47c23d921337bedd6a64ed09c4f18ce31220ac224178a4f6b",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
		],
	},
	{
		id: "session-private-pin-balance",
		file: "packages/durable/src/session/session.ts",
		sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
		reason:
			"Each private pin increments the incarnation count and creates a release closure with a private pinned flag. That closure decrements at most once; deletion occurs only when the count reaches zero. No other runtime path removes an individual pin count. The only bulk clear is in close, after synchronous close listeners detach all attached document observers and release their pins. Retire/recreate and task-terminal observation also release through the same idempotent closure. UnloadDocuments does not clear pins. Therefore a live release closure always finds its count; the nullish default of one is unreachable through the package API. Only that fallback arm is excluded. Repeated stop, shutdown, document retirement, multiple observers, task retirement and listener failure remain measured. Hashes bind both detach implementations and all pin-map writes; overriding private session machinery or native Map operations is outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "session-private-pin-balance:116",
				start: {
					line: 1036,
					column: 18,
				},
				end: {
					line: 1036,
					column: 54,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/session/observer.ts",
				sha256: "d89bf4e47fe19be87532aa8d74b853c4c265431f5c80eff3914b57ff797274a6",
			},
			{
				file: "packages/core/src/watch.ts",
				sha256: "e37f8357cb4209c137e9bb17e636a857a3b1b0116e0999604663ff353c517cc3",
			},
		],
	},
	{
		id: "edit-committed-diff-first-change",
		file: "packages/durable/src/tools/edit.ts",
		sha256: "f3f796c43c3fcfb0e72e9236c85528bb8cd3974a2fec218d26b9c3273526cae1",
		reason:
			"The edit tool obtains primitive baseContent and newContent from applyEditsToNormalizedContent, which throws if its result equals the original normalized content. The returned baseContent is that original content, so every successful edit reaches generateDiffString with unequal strings. Its fixed diffLines call uses no comparator, ignored whitespace, ignored final newline, edit limit or timeout. The installed line tokenizer preserves the input when nonempty tokens are joined; equality is exact. A completed diff of unequal strings therefore contains at least one added or removed component. generateDiffString assigns firstChangedLine before emitting the lines of any such component, even if its split line array is empty. Consequently the successful tool result cannot omit firstChangedLine. Only that conditional empty-object arm is exempt. Public equal-string diff calls, rejected no-op edits, fuzzy matches, line endings, rendering and actual file failures remain measured. Hashes bind the producer, renderer, installed diff implementation, entry and package version. The argument assumes native strings/arrays and unmodified vendor exports and prototypes; monkeypatching the shared diff instance or module resolution is outside the proof.",
		counters: [
			{
				metric: "branches",
				name: "successful edit includes its first changed line",
				start: {
					line: 108,
					column: 11,
				},
				end: {
					line: 108,
					column: null,
				},
				arm: 0,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/tools/edit-diff.ts",
				sha256: "0365387409ea2fd22724ed87fe65439a48c22aad543d53c8ce65fc9e005b5a35",
			},
			{
				file: "node_modules/diff/package.json",
				sha256: "1c625fe9bba43722c8d8fbd8c2b70edcab5473d75f8d66a862f9800b415aa014",
			},
			{
				file: "node_modules/diff/libesm/index.js",
				sha256: "b1f400fd24da44377867ede7ab847a34940423f8bbf3fc5475d8c7647759a2aa",
			},
			{
				file: "node_modules/diff/libesm/diff/line.js",
				sha256: "e3ef2d8c8c3a56f6b9fb04609f545b2aae2f84a02c31c5de3201aef1b0545f90",
			},
			{
				file: "node_modules/diff/libesm/diff/base.js",
				sha256: "faa81734df6ea7f8034efc5572ad1bbf19c50b300fdd183baf0d7813c5eec3b2",
			},
			{
				file: "node_modules/diff/libesm/util/params.js",
				sha256: "bb76a1c299071b6f8314bb7195ad701af06f092c629aed8b4fef4a7474ab3759",
			},
		],
	},
	{
		id: "writer-failure-recorded-before-wrap",
		file: "packages/durable/src/session/commit-writer.ts",
		sha256: "013c7735d43e9c4cc5cd03aa6c4876153eeac8f5ab425da37be7a79562c35764",
		reason:
			"Writer is private to SessionImpl: the sole runtime construction binds fail to SessionImpl.fail and failure to its private failure field. That field is assigned an error record before fail invokes the mutation line, close or reporting, and no runtime path clears it. Both callers of the private failed wrapper run after fail: the outer storage runner catch calls it directly after fail, and the rejected-part loop reaches it only after a rejection or stopped publication caused fail in the preceding block. Every path that creates a rejected part without an own error has already set stopped. An existing failure is retained by fail, including when its error value is undefined. Therefore the wrapper always sees a failure record and cannot select its fallback arm. Only this branch arm is exempt. Backend refusal, thrown storage errors, listener errors, lost receipts, publication failures and shutdown remain measured. Full source hashes bind the two callers, all failure-field writes, the sole runtime subclass and public package boundaries. Unsupported replacement of internal methods or private field mutation is outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "writer failure wrapper fallback",
				start: {
					line: 204,
					column: 27,
				},
				end: {
					line: 204,
					column: 61,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/runtime.ts",
				sha256: "13b7ca5947fcb995e7f5d9d7a3db824d36979dbf608ef3a55e79559be7d6ff49",
			},
			{
				file: "packages/durable/src/index.ts",
				sha256: "a36ba0bc86ab534c5d2aecea3b5b8c69cc2e1a0c1a3171ac62ba944274c20438",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
		],
	},
	{
		id: "watch-relevant-strict-descendants",
		file: "packages/durable/src/environments/node-watch.ts",
		sha256: "b6ba764cae3811dc91755a27afd6a74abbbd195277d99aea4f9c934260768549",
		reason:
			"relevant is a private helper with one caller: the right operand of inside(target.path, path) || relevant(target, path) in the native event handler. Equal paths satisfy that first operand and skip relevant. Inside relevant, the reverse containment guard returns before computing a subpath for unrelated paths. Thus every path reaching relative(target.path, path) is a strict descendant and its normalized relative path is nonempty. Only the empty-subpath conditional arm is exempt. Root events, ancestor events, sibling rejection, hidden exclusions, recursion, native notifications and polling stay measured. The full module binds the helper and its only caller. Standard node:path behavior for the normalized primitive paths produced by the watcher is assumed; replaced path functions or reflective calls to private code are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "watch-relevant-strict-descendants branches 5",
				start: {
					line: 44,
					column: 15,
				},
				end: {
					line: 44,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "contract-fingerprint-distinct-members",
		file: "packages/core/src/contracts/fingerprint.ts",
		sha256: "d30045ab7e671914c29407e4f8b85419071d37b7f1bd67c99dea2700ef273f36",
		reason:
			"The private members function builds its sort input from five native Maps in one owned contract shape. Declaration checks member kinds before materialize: a name in two different member kinds is rejected. Local declarations enumerate unique own keys into exactly one kind. Evolution clones those Maps, rejects a new name already present in any kind, and rechecks kind consistency after additions. Removing a member cannot introduce duplicates. The materialization inputs are private snapshots and no application callback runs while their primitive names are sorted. Therefore the comparator cannot receive equal names; only its final zero arm is exempt. Duplicate declarations and invalid kind changes remain measured at their earlier checks. The bound declaration, evolution and contract-data modules cover the producers and materialize callers. Mutating internal metadata through unsupported reflection or replacing native Map and sort functions is outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "contract-fingerprint-distinct-members branches 2",
				start: {
					line: 40,
					column: 68,
				},
				end: {
					line: 40,
					column: 82,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/core/src/contracts/declare.ts",
				sha256: "67794d287565be15871122e66fb11def2b805831022101ad5644a6a921ffb29f",
			},
			{
				file: "packages/core/src/contracts/evolve.ts",
				sha256: "433f5f8c3af564bda7a670ca16a383ed63b0d02e233d73c44ca07b0a16bda1e9",
			},
			{
				file: "packages/core/src/contracts/contract.ts",
				sha256: "090b68cf03ded8cc038d3b74de8de386d4536cbb7f2ee39b0630ec4b6c0eec2c",
			},
		],
	},
	{
		id: "table-fingerprint-distinct-keys",
		file: "packages/core/src/store/table.ts",
		sha256: "5abaffda514c17acb8197b83f5c1a6ac94de201c11de5553051cd1700f806dbd",
		reason:
			"The private ordered helper is called only for Object.entries(columns) and the native indexes Map. Its sole runtime caller is TableDefinition construction in this same module: record is a fresh Object.fromEntries result, and indexes is a fresh Map filled with set. Thus both iterables have distinct primitive string keys. The comparator has no callback or mutation capable of changing those keys; its a === b arm cannot execute. Only that arm is exempt. Key order, duplicate declarations, invalid columns, host indexes and fingerprint changes stay measured. The complete source binds the helper and its only caller. This does not cover fabricated ReadonlyMap implementations or direct internal-helper calls outside the package contract.",
		counters: [
			{
				metric: "branches",
				name: "table-fingerprint-distinct-keys branches 19",
				start: {
					line: 153,
					column: 54,
				},
				end: {
					line: 153,
					column: 83,
				},
				arm: 0,
			},
		],
	},
	{
		id: "indexeddb-initial-upgrade-version",
		file: "packages/durable/src/storage/indexeddb.ts",
		sha256: "26638b385bbef5d5378e6152b16406fc0614daec7ae5b41c1819ec5fe2097630",
		reason:
			"IndexedDbStorage.open always requests database version 1. A conforming IndexedDB factory fires upgradeneeded only when the existing version is lower than the requested version; absence of a database is represented by oldVersion 0. Database versions are positive integers, so 0 is the only possible lower version. An existing version 1 opens without that event, and an existing version above 1 rejects with VersionError. Thus this listener cannot receive an oldVersion other than 0 through its fixed open call. Only its false branch is exempt. Creation, reopening, rejected versions, missing metadata, request/transaction failures and closing stay measured. The complete module binds the requested version and listener. Custom factories that synthesize invalid IndexedDB events and reflective event injection are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "indexeddb-initial-upgrade-version branches 39",
				start: {
					line: 275,
					column: 3,
				},
				end: {
					line: 275,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "applier-native-table-name-errors",
		file: "packages/core/src/store/applier.ts",
		sha256: "8910bb01e9aeae43eab3db9cebfac13c87532888b26ddeb4568d04c27d5085d0",
		reason:
			"The table-name catch surrounds only iteration over parts and checkName(part, label). parts was just constructed by native split on the table name, so every part is a primitive string. checkName uses native regexp validation and JSON.stringify on that string, and explicitly throws new Error when validation fails. There are no application callbacks or mutable input reads within the try block. Every caught value is therefore an Error instance, and only its non-Error String(error) fallback is exempt. Invalid table names, malformed table structure, invalid columns, host-column errors and replay failures stay measured. Both complete modules bind the private call and validator. Replaced string/regexp/JSON intrinsics and non-string values violating the admitted StoreWrite shape are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "applier-native-table-name-errors branches 2",
				start: {
					line: 35,
					column: 26,
				},
				end: {
					line: 35,
					column: 80,
				},
				arm: 1,
			},
		],
		dependencies: [
			{
				file: "packages/core/src/contracts/names.ts",
				sha256: "5db6fc219ff6bc77d68ade46a9f243ff2ca09e807141b30ee9c557b85b92a855",
			},
		],
	},
	{
		id: "native-flush-handle-kind",
		file: "packages/durable/src/environments/node.ts",
		sha256: "d9049d22b5026ee306db22f409781b802841d2fb8605abb207e10bac3175c90a",
		reason:
			'flushFile opens its handle with native fs.promises.open(target, "r+"), which requests read/write access. Native writable opens reject directory inodes with EISDIR (or the corresponding Windows directory-open failure); only successful handles reach handle.stat(). An open descriptor keeps its original inode and file kind across path replacement, renaming and unlinking. Thus a successful writable handle cannot report isDirectory() true. Only that true branch and its throw statement are exempt. Directory rejection by open, missing files, permissions, sync failures, cancellation and handle cleanup remain measured. The complete Node environment module binds the writable open and fstat. Native-handle mocks, replaced filesystem methods and nonconforming filesystems are outside this argument.',
		counters: [
			{
				metric: "branches",
				name: "native-flush-handle-kind branches 13",
				start: {
					line: 151,
					column: 4,
				},
				end: {
					line: 151,
					column: null,
				},
				arm: 0,
			},
			{
				metric: "statements",
				name: "native-flush-handle-kind statements 66",
				start: {
					line: 151,
					column: 45,
				},
				end: {
					line: 151,
					column: null,
				},
			},
		],
	},
	{
		id: "snapshot-distinct-own-keys",
		file: "packages/core/src/contracts/snapshot.ts",
		sha256: "a033e7646be0133d308ddfab22e31d98780f14126580ea71363f125141d98a1d",
		reason:
			"entries() constructs result only by iterating Reflect.ownKeys(value). Native Reflect.ownKeys has no duplicate keys; a Proxy returning duplicate own keys throws before this sort. Symbol keys throw, and non-enumerable metadata keys are skipped rather than copied twice. The resulting array consists of fresh pairs whose first elements are distinct primitive strings. No pair or key is changed before or during the native sort. Consequently a comparator invocation cannot have equal keys, and only the final zero arm of a > b ? 1 : 0 is unreachable. The whole snapshot module binds construction and the comparator. Duplicate schema properties are represented by one object property; unsupported accessors, symbols and malformed schemas keep their measured rejection paths. Replaced native Reflect or Array intrinsics are outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "equal-key fallback while sorting distinct own schema keys",
				arm: 1,
				start: {
					line: 38,
					column: 48,
				},
				end: {
					line: 38,
					column: 62,
				},
			},
		],
	},
	{
		id: "codemode-private-call-rows",
		file: "packages/durable/src/codemode/codemode.ts",
		sha256: "5a3047d33340b51444a7d4e13a0a45bb6e2929cc1f360f7d136f51ecf7d7b28e",
		reason:
			"ScriptCall is private to this module and its rows Map never escapes. called() converts global model calls first, then creates a row for every resulting tool call before placing that call in held, waiting, or replay execution. Existing rows are retained for repeated IDs. The only callTool callers are the tool-only replay branch and the tool arm of launch(); launch receives calls from those same private queues. No method deletes or clears rows, including cancellation and completion. Therefore resolving executeTool for any admitted tool call implies rows.has(call.id), so the false arm of row !== undefined cannot execute through these callers. Tool errors, missing tools, cancellation, replay disagreement and late results remain measured. The bound whole module contains all row mutations and every callTool caller. This excludes reflection into this unexported class and custom sandboxes that violate the serialized-call contract by mutating a call after delivery.",
		counters: [
			{
				metric: "branches",
				name: "a completed sandbox tool call has no registered display row",
				arm: 1,
				start: {
					line: 649,
					column: 2,
				},
				end: {
					line: 659,
					column: null,
				},
			},
		],
	},
	{
		id: "jsonl-private-replay-error-objects",
		file: "packages/durable/src/storage/jsonl/storage.ts",
		sha256: "124829a5c0436adaa93188c21ae00fe189aab70224003027678b10f37d009a3b",
		dependencies: [
			{
				file: "packages/durable/src/storage/jsonl/wire.ts",
				sha256: "3f84ba1a221421d76b1106a7a01167e7e8bd213fac3de3e69d919b058837c1a9",
			},
			{
				file: "packages/durable/src/storage/memory.ts",
				sha256: "fef2332a0261e9e8fee10043fc79a0c63e7e9a2811c400b554240a24fa3db96c",
			},
			{
				file: "packages/durable/src/identifiers.ts",
				sha256: "3c997e7dc7999179b129ce8929d57f02308beed8b974c7f9a3e417d2d77af248",
			},
			{
				file: "packages/durable/src/errors.ts",
				sha256: "f10b38d6750c529e9ca73fa28053b52976d2fb081273668c18fbe258f8ab3658",
			},
			{
				file: "packages/core/src/json-changes/index.ts",
				sha256: "2b24fc4ef02f20f18f97f6abe3d001bfd1828d9e08831c8e913c116d8a36e150",
			},
		],
		reason:
			"This catch surrounds only replay into the private MemoryStorage instance, not file-system reads or storage callbacks. Marker and sidecar payloads were constructed by native JSON.parse without a reviver, validated by wire parsers, and rebuilt as ordinary objects and arrays. They contain no getters, proxies, functions, symbols or cycles. Memory preparation copies and freezes those values; its claim, address, version, duplicate-content and sequence checks throw Error objects. Copy resolution wraps every caught failure in Error. Its delta path applies the bound immutable delta functions, whose explicit rejections extend Error and whose remaining native array/object/string operations also throw Error objects under standard intrinsics. Applying the prepared replay only updates private maps, arrays, numeric cursors and document indexes, without invoking application callbacks. Therefore every caught replay failure is an Error, and only the non-Error cause fallback is exempt. Malformed data, invalid operations, missing bases, record collisions and replay corruption remain covered. This does not exempt caller-controlled writes to the public MemoryStorage API, injected prototype replacements, altered intrinsics or memory exhaustion. Complete source hashes bind parsing, replay, error construction and delta operations.",
		counters: [
			{
				metric: "branches",
				name: "private JSONL replay throws only error objects",
				arm: 1,
				start: {
					line: 450,
					column: 5,
				},
				end: {
					line: 450,
					column: null,
				},
			},
		],
	},
	{
		id: "writer-private-failure-disjunction",
		file: "packages/durable/src/session/commit-writer.ts",
		sha256: "013c7735d43e9c4cc5cd03aa6c4876153eeac8f5ab425da37be7a79562c35764",
		reason:
			"The inner else-if(stopped) is reached only inside if(rejection || stopped) and after the immediately preceding if(rejection) evaluated false. Both variables are locals of this one #store invocation. rejection is assigned only in the earlier storage catch; stopped is assigned only in the preceding for-loop. Neither local is assigned or captured by a callback between the outer and inner conditions, including across the intervening microtask yield. The filter and map callbacks read private rejection records and do not write either variable. Therefore reaching this inner test implies stopped is defined, and its missing else arm has no execution path. Only that branch arm is exempt. Commit refusal, storage exceptions, publication failures, an externally failed session, report failures, pending writes and all surrounding cleanup remain measured. This proof needs only the complete Writer source hash and standard language control flow.",
		counters: [
			{
				metric: "branches",
				name: "writer guarded failure disjunction",
				arm: 1,
				start: {
					line: 180,
					column: 62,
				},
				end: {
					line: 181,
					column: null,
				},
			},
		],
	},
	{
		id: "ownership-null-parent-is-conversation",
		file: "packages/durable/src/tasks/ownership.ts",
		sha256: "2ccbd2f05803e9e87d75efdc22165e115ce7d751acde312ab7895bb37a02a8d8",
		reason:
			"The guarded branch is reached only when #parent(child) returned null. Its numeric-child path returns undefined for an absent task, or taskParent(task), whose nullish expression returns either the non-null owner or a c-prefixed conversation string. That path cannot return null. Only the conversation-child path can read null from the conversation-owner map. Therefore the preceding parent===null check implies typeof child===string. The missing else arm has no supported execution path. The entire private parent function, taskParent and relink loop are bound together. This argument does not exclude undefined parents, missing tasks, unknown owners, pruning, load failures or any branch with a public callback.",
		counters: [
			{
				metric: "branches",
				name: "ownership null parent is conversation",
				arm: 1,
				start: {
					line: 154,
					column: 4,
				},
				end: {
					line: 157,
					column: null,
				},
			},
		],
	},
	{
		id: "task-graph-validated-conversation-owner",
		file: "packages/durable/src/tasks/task-graph.ts",
		sha256: "d430eb556a14d5135f359cbe70527be5a1b423f2b5a808d650347d21559a1241",
		dependencies: [
			{
				file: "packages/durable/src/session/transaction.ts",
				sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
			},
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/session/commit-writer.ts",
				sha256: "013c7735d43e9c4cc5cd03aa6c4876153eeac8f5ab425da37be7a79562c35764",
			},
			{
				file: "packages/durable/src/session/mutation-queue.ts",
				sha256: "79fa80067ab4f32245b1e1d4a2a447ef80bd254cd18b6c602816166db5e060b2",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
		],
		reason:
			"The graph mount initially scans every nonterminal task, without a conversation or registry filter. Each subsequent stored publication applies all task records to its private current view before projecting any conversation records. Transaction.#assemble rejects every owned conversation whose current owner is absent, completing, terminal or abort-marked. Its current task lookup includes the same staged replacements that feed the task publications. Thus an accepted owned-conversation publication always refers to a retained nonterminal graph node: an existing node was scanned or published earlier, or its creation/replacement appears in the first task pass of this publication. A terminal replacement cannot be combined with that conversation write because assembly refuses the whole commit. The focused atomic-refusal regression verifies this producer boundary. Only the false arm of current(key)!==undefined for an owned conversation is exempt. Custom storage that violates the Storage contract, externally mutating readonly graph snapshots or invoking private publication callbacks are outside this proof. Ordinary storage failures, unregistered task types, inactive tasks, listener failures and task completion remain measured.",
		counters: [
			{
				metric: "branches",
				name: "task graph validated conversation owner",
				arm: 1,
				start: {
					line: 245,
					column: 3,
				},
				end: {
					line: 245,
					column: null,
				},
			},
		],
	},
	{
		id: "deferred-private-prepared-adoption",
		file: "packages/durable/src/session/session.ts",
		sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
		dependencies: [
			{
				file: "packages/durable/src/session/transaction.ts",
				sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
			},
			{
				file: "packages/durable/src/session/commit-writer.ts",
				sha256: "013c7735d43e9c4cc5cd03aa6c4876153eeac8f5ab425da37be7a79562c35764",
			},
			{
				file: "packages/durable/src/session/mutation-queue.ts",
				sha256: "79fa80067ab4f32245b1e1d4a2a447ef80bd254cd18b6c602816166db5e060b2",
			},
			{
				file: "packages/durable/src/session/keys.ts",
				sha256: "319683209fc513b47c23d921337bedd6a64ed09c4f18ce31220ac224178a4f6b",
			},
			{
				file: "packages/durable/src/documents.ts",
				sha256: "60f93c0e3d05405ce9e990d59555151a12bf9f861354f8cbeeb2a9e3e54f9fd9",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
			{
				file: "packages/durable/src/index.ts",
				sha256: "a36ba0bc86ab534c5d2aecea3b5b8c69cc2e1a0c1a3171ac62ba944274c20438",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
			{
				file: "packages/core/src/json-changes/tracker.ts",
				sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
			},
		],
		reason:
			"The catch encloses only Transaction.adoptHeld, before clocks, timers, backend publication listeners or document observers run. The transaction has already settled successfully: it prepared each edit once and sealed its draft API. holdable rejects copied, newly created, retired, non-conversation or non-document writes. An unchanged existing-document plan still owns a prepared change and is only aborted; every changed plan owns a prepared change made by that exact loaded tracker. The mutation line serializes preparation. Session.#load waits on the address writer gate before reusing a tracker; writeKeys includes every changed document address, and Writer opens that gate only after its one-shot publication finishes. Cache unloading likewise drains the writer before dropping trackers. Consequently no supported concurrent transaction can adopt, abort or stale these private prepared objects before adoptHeld consumes them. The tracker adoption checks cannot fail, and its remaining operations only update private ordinary fields, arrays, maps and WeakRefs. No application callback runs in those operations. Only the return from this adoption-failure catch is exempt; storage failures, scope exceptions, timer failures and observer failures remain measured. This argument covers the declared public Session/Tx contract and the runtime's internal callers, not calls to private-module Transaction.discard/adopt methods on a sealed transaction, altered JavaScript intrinsics or memory exhaustion. Complete source hashes bind the producers, preparation/abort/adopt operations, gates, cache unloading, consumers and public type/export boundaries.",
		counters: [
			{
				metric: "statements",
				name: "deferred adoption fails after exclusive preparation and eligibility checks",
				start: {
					line: 442,
					column: 3,
				},
				end: {
					line: 442,
					column: null,
				},
			},
		],
	},
	{
		id: "inbox-stable-position-selection",
		file: "packages/durable/src/conversations/inbox.ts",
		sha256: "d2212b4ae174a8454d67cd2d5d32c26c9e7baac866916847e0e2cd557b0ed04e",
		dependencies: [
			{
				file: "packages/durable/src/session/transaction.ts",
				sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
			},
			{
				file: "packages/durable/src/agents/generation-task.ts",
				sha256: "c00dc33abc8319ffa5690da0d63a40249adb8ba48dd3e54f730247469c8d72f9",
			},
			{
				file: "packages/durable/src/conversations/submissions.ts",
				sha256: "06a49ceba49a477c324a118c116b61d48bc5d958a685e62a8af3dd7302ca8fed",
			},
			{
				file: "packages/durable/src/index.ts",
				sha256: "a36ba0bc86ab534c5d2aecea3b5b8c69cc2e1a0c1a3171ac62ba944274c20438",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
		],
		reason:
			"applyBoundary first partitions the positions in one transaction-local inbox: writes contains only mode write; users contains only steer/followUp. The writes loop appends entries and places or settles submissions; neither operation changes that draft inbox or calls extension code. appendEntry can await record lookup and ID allocation, but another transaction cannot access this isolated draft. The users loop likewise only appends entries and places submissions. The inbox is spliced only after both loops finish. Thus the indexed modes still have their selected classifications, so neither repeated refusal/continue arm executes. Internal callers obtain the boundary locally from the same transaction and do not expose it to hooks. Only InboxDoc and its data types, not applyBoundary, are in package exports. Corrupt private-module calls, mutation of native intrinsics and callbacks that somehow obtain another transaction's private draft are outside the supported contract.",
		counters: [
			{
				metric: "branches",
				name: "a selected context-write position has become a user input",
				start: {
					line: 76,
					column: 2,
				},
				end: {
					line: 76,
					column: null,
				},
				arm: 0,
			},
			{
				metric: "statements",
				name: "skip a selected context-write position of another mode",
				start: {
					line: 76,
					column: 29,
				},
				end: {
					line: 76,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "a selected user-input position has become a context write",
				start: {
					line: 89,
					column: 2,
				},
				end: {
					line: 89,
					column: null,
				},
				arm: 0,
			},
			{
				metric: "statements",
				name: "skip a selected user-input position of write mode",
				start: {
					line: 89,
					column: 29,
				},
				end: {
					line: 89,
					column: null,
				},
			},
		],
	},
	{
		id: "deferred-hold-conversation-scope",
		file: "packages/durable/src/session/session.ts",
		sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
		dependencies: [
			{
				file: "packages/durable/src/session/transaction.ts",
				sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
			},
		],
		reason:
			"The private holds map starts empty. Its only insertion is #hold, reached with the result of Transaction.holdable. That producer rejects every plan unless its existing record has conversation scope, latest history and initial fork behavior. #hold retains that same loaded record. Later map operations select, remove or clear those holds and never insert a new kind or replace their records. Document record scope is immutable under the Storage contract. Therefore every hold selected by #storeHeld has conversation scope, and the undefined conversationId fallback cannot execute. Session- and task-scoped changes still use ordinary stored commits and remain measured. The producer and all map mutation/selection sites are bound by complete source hashes.",
		counters: [
			{
				metric: "branches",
				name: "a deferred held document has a non-conversation scope",
				start: {
					line: 551,
					column: 20,
				},
				end: {
					line: 551,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "conformance-asserted-snapshot-shapes",
		file: "packages/durable/src/conformance/storage-conformance.ts",
		sha256: "898218f2d9d66c9eb9ef07a037a20af1d2d2c8cbe540687cbbef91017d309d4e",
		dependencies: [
			{
				file: "packages/durable/src/conformance/assertions.ts",
				sha256: "d55787df9b8b1a2ca4bbd1749252e7e75c4d7f492858509c0fa7f810149a0528",
			},
			{
				file: "packages/durable/src/conformance/types.ts",
				sha256: "8b861fb0009c47f16a25a7ff465ad955c51561fb6833e9f2b14aaf0b206f1c66",
			},
		],
		reason:
			"The conformance case first asserts deep equality of its entry data, task state and submission detail against fixed plain JSON fixtures. A functioning assertion adapter rejects different shapes before execution reaches the repeated pending-state check or array guard. The intervening nested-count mutations do not change items, codes or task status. Likewise the document-copy case asserts the exact observed plain JSON value, including its items array, immediately before checking that array again. There is no await or callback between each successful assertion and the repeated check. Thus the pending-state false arm and these two array-refusal branches and throws are unreachable for valid JSON snapshots with conforming assertions. Incorrect snapshots still fail at the preceding assertions and remain tested. Assertion functions that silently accept unequal values, mutating accessors and replacing standard array intrinsics are outside this argument. The separate later reread of replacement rows is not exempt, since it can observe a new backend result.",
		counters: [
			{
				metric: "branches",
				name: "asserted pending task has a different state",
				start: {
					line: 276,
					column: 3,
				},
				end: {
					line: 276,
					column: null,
				},
				arm: 1,
			},
			{
				metric: "branches",
				name: "asserted stored arrays have a different shape",
				start: {
					line: 279,
					column: 4,
				},
				end: {
					line: 279,
					column: null,
				},
				arm: 0,
			},
			{
				metric: "statements",
				name: "throw after asserting stored arrays",
				start: {
					line: 279,
					column: 31,
				},
				end: {
					line: 279,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "asserted document items are not an array",
				start: {
					line: 978,
					column: 2,
				},
				end: {
					line: 978,
					column: null,
				},
				arm: 0,
			},
			{
				metric: "statements",
				name: "throw after asserting document items",
				start: {
					line: 978,
					column: 29,
				},
				end: {
					line: 978,
					column: null,
				},
			},
		],
	},
	{
		id: "memory-status-index-membership",
		file: "packages/durable/src/storage/memory.ts",
		sha256: "fef2332a0261e9e8fee10043fc79a0c63e7e9a2811c400b554240a24fa3db96c",
		dependencies: [],
		reason:
			"The private task and submission maps and their status indexes start empty. Their only insertion/update paths are the synchronous task and submission cases of #applyRow. A new row inserts its ID into the selected status index before storing the row; an unchanged status retains the same index; a changed status removes from the previous index and inserts into the new one before storing the replacement. remove has exactly those two callers, each guarded by an existing previous row and a changed status. No map or index escapes, no callback or await occurs during those operations, and stored writes are detached and frozen before application. Induction over row applications therefore puts every previous ID in the selected old-status index, so the removal-miss arm cannot execute. Out-of-order prepared commits and multiple updates retain this membership invariant. Normal status transitions and sorted scans remain measured.",
		counters: [
			{
				metric: "branches",
				name: "existing status row is missing from its private index",
				start: {
					line: 116,
					column: 1,
				},
				end: {
					line: 116,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "jsonl-native-utf8-error",
		file: "packages/durable/src/storage/jsonl/storage.ts",
		sha256: "124829a5c0436adaa93188c21ae00fe189aab70224003027678b10f37d009a3b",
		dependencies: [],
		reason:
			"The guarded statement calls the native fatal TextDecoder.decode method on a native Uint8Array subarray. Malformed UTF-8 throws a same-realm TypeError; other native argument failures are also Errors. No custom callback runs in the guarded expression. Only the non-Error cause fallback in this catch is exempt. Invalid UTF-8 and its corruption error remain measured. Replacing TextDecoder or native byte-view methods is outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "native UTF-8 decoding throws a non-Error value",
				start: {
					line: 325,
					column: 5,
				},
				end: {
					line: 325,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "jsonl-native-parser-error",
		file: "packages/durable/src/storage/jsonl/wire.ts",
		sha256: "3f84ba1a221421d76b1106a7a01167e7e8bd213fac3de3e69d919b058837c1a9",
		dependencies: [],
		reason:
			"The private decode helper calls the standard JSON.parse intrinsic on a primitive string, without a reviver or any user callback. Every parse failure is a same-realm Error. Only the non-Error cause fallback is exempt. Invalid complete markers and sidecars, including their corruption error and cause, remain measured. Replacing JSON.parse or supplying objects instead of the supported string input is outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "native JSONL parser throws a non-Error value",
				start: {
					line: 64,
					column: 70,
				},
				end: {
					line: 64,
					column: 112,
				},
				arm: 1,
			},
		],
	},
	{
		id: "node-binary-reader-explicit-follow-option",
		file: "packages/durable/src/environments/node-files.ts",
		sha256: "3555de20897a67d92eea8788e6b3f98ae1c607dfe66504f95971693164831e68",
		dependencies: [
			{
				file: "packages/durable/src/environments/node.ts",
				sha256: "d9049d22b5026ee306db22f409781b802841d2fb8605abb207e10bac3175c90a",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
		],
		reason:
			"openRegular is a private helper with exactly one call, inside openBytes, and that call always supplies its noFollow boolean. The only shipped caller of openBytes is NodeExecutionEnv.openBinaryReader, which supplies options?.noFollow === true even when options is absent. Neither helper module is a package export. Therefore the default-argument expression on openRegular cannot execute through the package API. Both true and false byte-reader behavior, regular-file acquisition failures and symbolic-link handling remain measured; only this private default parameter counter is exempt.",
		counters: [
			{
				metric: "branches",
				name: "private regular-file opener receives no follow argument",
				start: {
					line: 239,
					column: 41,
				},
				end: {
					line: 239,
					column: 80,
				},
				arm: 0,
			},
		],
	},
	{
		id: "tool-search-ranked-name-presence",
		file: "packages/durable/src/tool-search/tool-search.ts",
		sha256: "686def4a61c2a613f8c4c39c5d5b2a257bc980addd02e32385a01af8acf7a21d",
		dependencies: [
			{
				file: "packages/durable/src/search.ts",
				sha256: "d7b17a135edacbed5f057c09e659945481d759d913457fa898574487bb5a5636",
			},
			{
				file: "packages/durable/src/runtime-types.ts",
				sha256: "7bc5e7a821477170a04d0e4127bd8fe2ce79ffe829970a123ce5a5f641a19d33",
			},
		],
		reason:
			"Tool discovery builds the local document array synchronously from the deferred tool array, and rankDocuments returns names only from that array by map, filter, sort and slice. The subsequent find uses the same unchanged deferred tools; no await or extension callback intervenes between ranking and lookup. A supported ToolRegistration has a required string description, including an allowed empty string. Thus neither a missing ranked name nor a nullish description can reach the fallback. Both a nonempty and empty search result remain measured. Mutating getters or invalid tool records are outside this argument. The producer and tool contract are hash-bound with the consumer.",
		counters: [
			{
				metric: "branches",
				name: "ranked deferred tool has no declared description",
				start: {
					line: 61,
					column: 21,
				},
				end: {
					line: 61,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "partial-arguments-filtered-root-change",
		file: "packages/durable/src/agents/streaming-message-changes.ts",
		sha256: "0dcc6ead3deb85bcda526ac2829122efa43f5d8d9709f96708ab6ea7b204958b",
		dependencies: [
			{
				file: "packages/durable/src/agents/generation-task.ts",
				sha256: "c00dc33abc8319ffa5690da0d63a40249adb8ba48dd3e54f730247469c8d72f9",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
		],
		reason:
			"PartialChanges.observe rejects and removes a tool block when its parser emits a root change that is not a set of a non-array object. Only the accepted changes enter the private block array. take transfers that array into the local batch, and restore only prepends previously accepted changes. The sole runtime caller in generation creates the batch locally and passes it unchanged to commit or restore; neither callbacks nor the public package API expose or replace it. Therefore a root change reaching commit always satisfies the repeated set/object test. Only that conditional false arm is exempt. Valid nested sets, appends, invalid streamed roots and publication retries remain measured. Manually constructed or mutated PartialCommit objects passed through a private module import are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "accepted root argument change fails its repeated shape test",
				start: {
					line: 88,
					column: 5,
				},
				end: {
					line: 88,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "transcript-private-pending-request-identity",
		file: "packages/durable/src/conversations/transcript.ts",
		sha256: "8e02af246658dba5c2153bf5106b1093dd39b51dba40a68034c964a18024421c",
		reason:
			"#once inserts a native promise into the private loading map only when that key is absent. A second caller returns the same promise without replacing it. The only deletion is the single release callback registered on fulfillment and rejection of that exact promise; a native promise settles once, so only one of those registrations runs. Neither merge nor any loader callback can access or mutate the private map. Consequently the promise still owns its key when release checks it, and the mismatched identity arm cannot occur. Genuine failed loads, deduplicated simultaneous callers and retries remain measured. This assumes standard Map and Promise intrinsics, not global replacement.",
		counters: [
			{
				metric: "branches",
				name: "transcript-private-pending-request-identity 97 1",
				start: {
					line: 97,
					column: 3,
				},
				end: {
					line: 97,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "transaction-private-owner-presence",
		file: "packages/durable/src/session/transaction.ts",
		sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
		dependencies: [
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
		],
		reason:
			"Before staging an owned conversation or a new owned task, Transaction reads and requires its owner through #currentTask. That method reads either a private staged record or the memoized #committedTask promise. The private task-edit map never deletes or resets an entry, and every staged replacement is a defined record. The newly created conversation copies its owner ID and new tasks copy their validated owner ID. Later assembly may observe that same owner as terminal, completing or abort-marked (all measured rejection paths), but cannot observe it absent. Readonly record contracts and the private map are assumed; no caller can remove that cached promise or substitute internal maps through the retained package API. The owner checks at initial acquisition remain required and measured.",
		counters: [
			{
				metric: "statements",
				name: "transaction-private-owner-presence statements 281",
				start: {
					line: 613,
					column: 15,
				},
				end: {
					line: 613,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "transaction-private-owner-presence branches 85 0",
				start: {
					line: 613,
					column: 3,
				},
				end: {
					line: 613,
					column: null,
				},
				arm: 0,
			},
			{
				metric: "statements",
				name: "transaction-private-owner-presence statements 292",
				start: {
					line: 622,
					column: 15,
				},
				end: {
					line: 622,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "transaction-private-owner-presence branches 91 0",
				start: {
					line: 622,
					column: 3,
				},
				end: {
					line: 622,
					column: null,
				},
				arm: 0,
			},
		],
	},
	{
		id: "transaction-private-held-eligibility",
		file: "packages/durable/src/session/transaction.ts",
		sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
		dependencies: [
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
		],
		reason:
			"holdable first rejects any assembled write that is not document.change. Every plan containing content contributes that exact content to the assembled writes, and every retiring plan contributes document.retire. A plan with neither content nor retirement is skipped before this guard. For the remaining plan, neither retirement nor creation nor copy can pass the initial write-type filter. documentPlan produces document.change only from the existing loaded-document branch. Thus retirement, missing loaded state and non-change content cannot satisfy this later guard. Version and scope eligibility checks remain measured. The whole plan producer, assembly pass, filter and only Session callsite are hash-bound.",
		counters: [
			{
				metric: "statements",
				name: "transaction-private-held-eligibility statements 395",
				start: {
					line: 744,
					column: 88,
				},
				end: {
					line: 744,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "transaction-private-held-eligibility branches 137 0",
				start: {
					line: 744,
					column: 3,
				},
				end: {
					line: 744,
					column: null,
				},
				arm: 0,
			},
		],
	},
	{
		id: "transaction-private-copy-scope",
		file: "packages/durable/src/session/transaction.ts",
		sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
		dependencies: [
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
			{
				file: "packages/durable/src/session/forks.ts",
				sha256: "c9f69a97fa76508c522a7932794bea037d24e6879dbbae610487e1cebec5c2a8",
			},
		],
		reason:
			"The only copy target staged by Transaction comes from prepareForkDocumentCopies. That producer builds an owned fresh scope literal with kind conversation and the new child conversation ID, independent of source-scope fields. documentPlan retains that record. Acquiring a copied document changes its target to a new-document target and therefore removes it from the copy branch. Adoption copies createdAt and possibly retiredAt, retaining the scope. No private plan is exposed for caller replacement. Thus a remaining document.copy publication cannot have a non-conversation scope. Raw Storage document.copy inputs and their validation remain measured; this proof concerns only Session-generated copy plans.",
		counters: [
			{
				metric: "statements",
				name: "transaction-private-copy-scope statements 466",
				start: {
					line: 846,
					column: 46,
				},
				end: {
					line: 846,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "transaction-private-copy-scope branches 169 0",
				start: {
					line: 846,
					column: 4,
				},
				end: {
					line: 846,
					column: null,
				},
				arm: 0,
			},
		],
	},
	{
		id: "transaction-private-held-scope",
		file: "packages/durable/src/session/transaction.ts",
		sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
		dependencies: [
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
			{
				file: "packages/durable/src/documents.ts",
				sha256: "60f93c0e3d05405ce9e990d59555151a12bf9f861354f8cbeeb2a9e3e54f9fd9",
			},
		],
		reason:
			"Session creates its private held-document entries only from candidates returned by holdable, whose eligibility requires a conversation-scoped latest/initial document. Holds are keyed by globally unique immutable document ID and takeHeld obtains a hold only by the matching plan.record.id. A new-document plan is skipped before lookup. The existing plan record belongs to that same document incarnation and retains its immutable scope, so the successful hold lookup always has a conversation scope. Scope validation, document ID ownership and the sole host caller are bound. Fabricating an internal TransactionHost or replacing private held maps is outside the package API; raw Storage adapters remain responsible for their documented immutable-record contract.",
		counters: [
			{
				metric: "branches",
				name: "transaction-private-held-scope branches 152 1",
				start: {
					line: 801,
					column: 3,
				},
				end: {
					line: 801,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "transaction-private-held-publication",
		file: "packages/durable/src/session/transaction.ts",
		sha256: "8a5d67633bad7e8e2937476e220dc0f0cbc16639bbc2e22d17f5766ae01e3000",
		dependencies: [
			{
				file: "packages/durable/src/session/session.ts",
				sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
			},
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
			{
				file: "packages/durable/package.json",
				sha256: "e11ca29b32f71386ceeb00b13c94b9c23615f4044247ce90cf3e14487c18356e",
			},
		],
		reason:
			"takeHeld is the sole assignment of plan.held. It assigns only when plan.retire is false and then replaces plan.content with a document.change write. Session calls it after transaction settlement and membership admission, and passes the sealed transaction directly to writer adoption; no later path edits plans or calls takeHeld again before adoption. Consequently a plan with held metadata reaches the change publication branch, with type document and kind change. A retiring plan never receives held metadata. The fallback publication arm therefore cannot be selected. Real held retirement, held replacement, ordinary publication and observed/stored distinctions remain measured.",
		counters: [
			{
				metric: "branches",
				name: "transaction-private-held-publication branches 176 1",
				start: {
					line: 871,
					column: 5,
				},
				end: {
					line: 873,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "nested-tool-settlement-normalized-content",
		file: "packages/durable/src/agents/tool-execution.ts",
		sha256: "9e3458e1997efafe3f0460e28ea70576e92d9e5e0c1a5ae4ace3f6641f109093",
		dependencies: [],
		reason:
			"The private settle function has three callers. reject passes the new result from afterRuntimeResult; settleFromSlot also passes that normalizer result; execute passes the new result from prepareResult. Both normalizers return fresh object literals with own output and diagnostics fields after all extension callbacks, using bounded content and fresh arrays. The private build closures return those exact normalized objects. Neither object escapes to a callback that could delete or replace these fields before settle reads them. Therefore the nested settlement diagnostics and output nullish fallbacks cannot execute. Only these two repeated fallbacks are exempt; missing raw tool output, missing raw diagnostics, hook rewrites, errors, cancellation and schema validation remain measured. The whole owner binds all callers, both normalizers, the closures and the private consumer. Standard own-data object and array behavior is assumed, without replacing private methods or native intrinsics.",
		counters: [
			{
				metric: "branches",
				name: "normalized nested settlement has no diagnostics array",
				start: {
					line: 983,
					column: 18,
				},
				end: {
					line: 983,
					column: null,
				},
				arm: 1,
			},
			{
				metric: "branches",
				name: "normalized nested settlement has no output array",
				start: {
					line: 995,
					column: 40,
				},
				end: {
					line: 995,
					column: 59,
				},
				arm: 1,
			},
		],
	},
	{
		id: "generation-private-planned-models",
		file: "packages/durable/src/agents/generation-task.ts",
		sha256: "c00dc33abc8319ffa5690da0d63a40249adb8ba48dd3e54f730247469c8d72f9",
		dependencies: [
			{
				file: "packages/durable/src/agents/prompt-builder.ts",
				sha256: "0542dd9e3183b95e9ce3b1578e18984a3bb1946babca9312c8538e4752ee42bc",
			},
		],
		reason:
			"The only caller of the private thresholdCompaction passes the freshly returned array from planSystemEntries in the same synchronous declaration. Every returned element comes from the private entry helper, which creates an own model field containing a system-message array. The baseline spread preserves that field and adds only edits; the remaining returns call entry directly or map patches through entry. Empty planner output has no flatMap callback. No await, publication or caller callback can access and remove these fresh model fields between planning and the private flatMap. Thus the per-entry absent-model fallback cannot execute. Only this fallback is exempt; section rendering, empty plans, token estimates and actual compaction thresholds remain measured. The complete caller and producer modules are hash-bound. This assumes standard own-data and array intrinsics without module replacement.",
		counters: [
			{
				metric: "branches",
				name: "freshly planned system entry has no model messages",
				start: {
					line: 549,
					column: 30,
				},
				end: {
					line: 549,
					column: 47,
				},
				arm: 1,
			},
		],
	},
	{
		id: "line-scanner-private-selected-range",
		file: "packages/durable/src/environments/line-scan.ts",
		sha256: "a0a30b970f6cbd17e90de463fb982ee575b45816a2ba5bea7af879dc3c759db7",
		dependencies: [
			{
				file: "packages/durable/src/environments/decode.ts",
				sha256: "00d9d590d0098ba2482352d95acd6a978573f7044ffdc291d085e3713d6eb25f",
			},
		],
		reason:
			"Construction initializes decodedLine to the validated inclusive start line. It only increments for LF characters in the private count helper. push selects bytes beginning after the LF that reaches the start line and ending before the LF that would reach the exclusive end line. The bound UTF-8 decoder emits LF only for a selected byte 0x0a; malformed sequences and decoder flushing cannot synthesize LF from other bytes. Consequently the selected decoded stream contains at most end-start-1 LF characters for a finite end, and decodedLine stays at least start and below end for every loop iteration, including empty finish output and later chunks beyond the saved end. With an infinite end it remains finite and below Infinity. Only the false arm of this repeated bounds guard is exempt. Invalid ranges, byte offsets, chunk boundaries, BOMs, invalid UTF-8 and EOF stay measured. The complete scanner and decoder factory are hash-bound. Input chunks must remain stable during each synchronous push, with standard Uint8Array and TextDecoder behavior; concurrent shared-buffer mutation and replaced native methods are outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "private selected decoder advances outside its admitted line range",
				start: {
					line: 58,
					column: 3,
				},
				end: {
					line: 63,
					column: null,
				},
				arm: 1,
			},
		],
	},
	{
		id: "runtime-default-client-identity",
		file: "packages/durable/src/runtime.ts",
		sha256: "13b7ca5947fcb995e7f5d9d7a3db824d36979dbf608ef3a55e79559be7d6ff49",
		dependencies: [
			{
				file: "packages/ai/src/utils/identity.ts",
				sha256: "7f06eb0be19021b432511f06dbbe7b7589ad23df8be57f1422ec980841db0e62",
			},
			{
				file: "packages/ai/src/index.ts",
				sha256: "9fd4da560467ec78fde2d7ab425475365e16a3619470b238c4cb6d2ff7958d32",
			},
		],
		reason:
			"modelsGetter always passes DEFAULT_RUNTIME_IDENTITY as the first source to mergeClientIdentity. That exported const is initialized to an ordinary object and cannot be reassigned by a consumer. The source-bound merge loop initializes merged to an object for every truthy source before reading any fields, and never resets it. Therefore the call either returns a defined object or throws; it cannot return undefined. Mutating attribution fields, passing an absent user identity or throwing from a user getter does not make this nullish fallback execute. Only this repeated fallback is exempt. The caller, merging implementation and root export are hash-bound. This assumes ordinary module execution without replacing ESM imports, native intrinsics or the private caller.",
		counters: [
			{
				metric: "branches",
				name: "merging a defined default identity returns no identity",
				arm: 1,
				start: {
					line: 181,
					column: 18,
				},
				end: {
					line: 181,
					column: null,
				},
			},
		],
	},
	{
		id: "image-private-header-byte-bounds",
		file: "packages/durable/src/tools/image.ts",
		sha256: "790321772c8f916598a7b5c6b5eb20c5d4479a2957e32d0245083b3d4dd2061b",
		reason:
			"The private little-endian u16 reads only complete native Uint8Array headers. BMP detection requires 26 bytes for DIB 12 (reads through byte 25), or 30 bytes for DIB 40 through 124 (through byte 29); its u32 reads stop at byte 17. GIF dimensions require 10 bytes and read through byte 9. All WebP dimensions require 30 bytes: VP8 reads through 29, VP8L through 24, and VP8X through 29. These are all little-endian callers; PNG and JPEG use the separately measured big-endian arm. No await or caller callback can shrink the native view between each length guard and read. The source-bound module contains every private reader and caller. This argument assumes genuine native byte views, stable native length semantics and standard intrinsics; it excludes fabricated views, shadowed length accessors, detached buffers during replaced built-ins and reflective calls to private readers. Short reads from the public ByteSource and big-endian fallbacks remain measured. Raw counters remain recorded.",
		counters: [
			{
				metric: "branches",
				name: "little-endian first byte is outside a validated header",
				arm: 1,
				start: {
					line: 9,
					column: 5,
				},
				end: {
					line: 9,
					column: 28,
				},
			},
			{
				metric: "branches",
				name: "little-endian second byte is outside a validated header",
				arm: 1,
				start: {
					line: 9,
					column: 28,
				},
				end: {
					line: 9,
					column: 54,
				},
			},
			{
				metric: "branches",
				name: "VP8X width high byte is outside its validated header",
				arm: 1,
				start: {
					line: 82,
					column: 30,
				},
				end: {
					line: 82,
					column: 48,
				},
			},
			{
				metric: "branches",
				name: "VP8X height high byte is outside its validated header",
				arm: 1,
				start: {
					line: 83,
					column: 31,
				},
				end: {
					line: 83,
					column: 49,
				},
			},
		],
	},
	{
		id: "sqlite-nonempty-cache-iterator",
		file: "packages/core/src/sqlite/node.ts",
		sha256: "fcd1bc74aee48aa2d1f3fa14765f4fc0b3c1587f54419bf5a8d6503b9e655818",
		reason:
			"NodeSqliteDatabase constructs a fresh native Map for its statement cache, and TransactionStatements shares that same Map. The private prepared method enters eviction only after setting the new entry and checking size greater than 256. It obtains keys().next() immediately, with no await, user callback or mutation between the positive size check and the iterator read. Thus done cannot be true. Only the false arm of this repeated nonempty guard is exempt. Cache growth, eviction, reuse, transaction lifecycle and native SQLite failures remain measured. The complete cache constructor and all private callers are source-bound. Standard native Map methods are assumed; replacing the instance methods or native prototypes is outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "a nonempty prepared-statement cache has no oldest entry",
				arm: 1,
				start: {
					line: 37,
					column: 3,
				},
				end: {
					line: 37,
					column: null,
				},
			},
		],
	},
	{
		id: "watch-private-normalized-options",
		file: "packages/durable/src/environments/node-watch.ts",
		sha256: "b6ba764cae3811dc91755a27afd6a74abbbd195277d99aea4f9c934260768549",
		reason:
			"The private constructor creates a fresh ordinary options object and assigns both pollIntervalMs and maxDirectories with nullish defaults. No reference to this object escapes, no method mutates either field, and the object itself is never reassigned. Thus both later nullish fallbacks are unreachable. Zero, NaN, negative and explicit numeric options are not excluded; they are defined values. The complete constructor and consumers are source-bound. Standard native object behavior and unchanged private fields are assumed.",
		counters: [
			{
				metric: "branches",
				name: "polling uses an absent normalized interval",
				arm: 1,
				start: {
					line: 138,
					column: 50,
				},
				end: {
					line: 138,
					column: 86,
				},
			},
			{
				metric: "branches",
				name: "inventory uses an absent normalized directory limit",
				arm: 1,
				start: {
					line: 245,
					column: 28,
				},
				end: {
					line: 245,
					column: null,
				},
			},
		],
	},
	{
		id: "watch-private-inventory-membership",
		file: "packages/durable/src/environments/node-watch.ts",
		sha256: "b6ba764cae3811dc91755a27afd6a74abbbd195277d99aea4f9c934260768549",
		reason:
			"The private inventory Map only gains entries and never deletes them. walk is called for a root only after its observed entry is a directory, or for a child only after observing a directory entry. Its entries.get(path) cannot be absent. install builds wanted only from coverage keys produced for existing entries, or from targets and ancestors whose entries were just checked as directories. That same local entries Map never escapes or changes during installation. Consequently an installed wanted path cannot lack an inventory entry. Native watcher callbacks receive paths and cannot mutate this private inventory. Only those repeated membership guards are exempt; missing files, scan failures and watcher installation errors remain measured.",
		counters: [
			{
				metric: "branches",
				name: "a directory admitted to walk has no inventory entry",
				arm: 1,
				start: {
					line: 243,
					column: 4,
				},
				end: {
					line: 243,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "a wanted native watcher has no inventory entry",
				arm: 0,
				start: {
					line: 289,
					column: 3,
				},
				end: {
					line: 289,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "skip a wanted path absent from its private inventory",
				start: {
					line: 289,
					column: 28,
				},
				end: {
					line: 289,
					column: null,
				},
			},
		],
	},
	{
		id: "watch-native-fallback-mode",
		file: "packages/durable/src/environments/node-watch.ts",
		sha256: "b6ba764cae3811dc91755a27afd6a74abbbd195277d99aea4f9c934260768549",
		reason:
			"fallback has one private caller in install. install returns immediately unless mode is native. Mode can change after construction only inside fallback, which always returns true after changing it to polling. Its caller immediately returns on that true result. There is no await, user callback or reentrant fallback invocation between the native guard and the repeated polling check. Therefore the repeated polling return is unreachable. Watcher creation errors, permission errors and the actual native-to-polling transition remain measured. The complete mode state machine is bound; no native function replacement or private-field mutation is assumed.",
		counters: [
			{
				metric: "branches",
				name: "a native fallback begins while already polling",
				arm: 0,
				start: {
					line: 320,
					column: 2,
				},
				end: {
					line: 320,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "return from a repeated polling-mode guard",
				start: {
					line: 320,
					column: 32,
				},
				end: {
					line: 320,
					column: null,
				},
			},
		],
	},
	{
		id: "watch-private-reported-ancestry",
		file: "packages/durable/src/environments/node-watch.ts",
		sha256: "b6ba764cae3811dc91755a27afd6a74abbbd195277d99aea4f9c934260768549",
		reason:
			"reported has only two callers. event calls it only after proving the event is an ancestor of a target or relevant to a target. synchronize calls it only for entries from inventory, whose paths are targets, ancestors, or discovered descendants of those targets. A descendant or target returns from the first check; an ancestor is found in the second. The targets are resolved copies, are private and never change. Thus the final nullish path fallback cannot execute. This binds all callers and inventory producers, with ordinary normalized Node paths and standard native Map and path operations.",
		counters: [
			{
				metric: "branches",
				name: "an inventoried or in-scope event has no related target",
				arm: 1,
				start: {
					line: 172,
					column: 9,
				},
				end: {
					line: 172,
					column: null,
				},
			},
		],
	},
	{
		id: "validator-resolved-reference-traversal",
		file: "packages/core/src/data/validator.ts",
		sha256: "613351b6f505ac5a64468fcd714eb4073f5bef1a25524bb4c2dc9bcd72fa2605",
		reason:
			"guardedReference has one local caller. Before calling it, validationSchema rejects local references for which TypeBox Pointer.Get returns undefined. Pointer.Get and guardedReference traverse the same decoded JSON Pointer fragments and use the same non-null object condition. If any intermediate value were primitive or absent, Pointer.Get would have returned undefined and the earlier guard would already have thrown. A primitive final value does not enter another iteration. The owned schema snapshot rejects accessors and copies ordinary data, so no getter can change the path between the two traversals. Only this repeated intermediate-node rejection is exempt. Unresolved references and malformed public schemas stay measured. The full validator, schema snapshot, installed pointer/guard implementations and their export chain are hash-bound. The argument excludes vendor replacement, getters that mutate schemas and reflective calls to private helpers.",
		counters: [
			{
				metric: "branches",
				name: "an already-resolved local reference traverses a primitive intermediate",
				arm: 1,
				start: {
					line: 290,
					column: 2,
				},
				end: {
					line: 294,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "continue a checked reference through a non-object intermediate",
				start: {
					line: 294,
					column: 9,
				},
				end: {
					line: 294,
					column: null,
				},
			},
		],
		dependencies: [
			{
				file: "packages/core/src/contracts/snapshot.ts",
				sha256: "a033e7646be0133d308ddfab22e31d98780f14126580ea71363f125141d98a1d",
			},
			{
				file: "node_modules/typebox/package.json",
				sha256: "e24194d0cae1bb878370b4782b31bdcaed8faefead1a545b99b6a3f00c4de7f9",
			},
			{
				file: "node_modules/typebox/build/value/index.mjs",
				sha256: "8d09532c9198a51443ff5af9423a9d771f999493b065294aae6b71a11b87e0bc",
			},
			{
				file: "node_modules/typebox/build/value/value.mjs",
				sha256: "4e2948390e27c53f0a63bcd4813cd7517daf1a9cb5719ec86751f81cacc0ac52",
			},
			{
				file: "node_modules/typebox/build/value/pointer/index.mjs",
				sha256: "5693633a564282dbe8a2089f4aaeb28fdf4b8cf614de92b6e374eb0228525119",
			},
			{
				file: "node_modules/typebox/build/schema/pointer/index.mjs",
				sha256: "0bd9e9b6aa9982a32a39126d3e36b6358c7950cc3032ffe88f5ca1ec9c6b1076",
			},
			{
				file: "node_modules/typebox/build/schema/pointer/pointer.mjs",
				sha256: "bde28f489c786c530ed6e154efee57521c5ec39107f6317c05d0cae0f00eb496",
			},
			{
				file: "node_modules/typebox/build/guard/index.mjs",
				sha256: "77d13e52aade73c95328eaf4a634e41a330a46079402e7333dfb7de63be32c90",
			},
			{
				file: "node_modules/typebox/build/guard/guard.mjs",
				sha256: "a3a99fa3d4d84274349dc45c901c38db7cef431ff038de638008f8dd3e1f446a",
			},
		],
	},
	{
		id: "delta-private-copy-containers",
		file: "packages/core/src/json-changes/index.ts",
		sha256: "2b24fc4ef02f20f18f97f6abe3d001bfd1828d9e08831c8e913c116d8a36e150",
		reason:
			"The copy arrow is local to copyPath and never escapes. Its only calls pass root after the outer container guard, or child after the loop container guard. Both are the same lexical values checked immediately before the calls. No callback, await, assignment or mutation can turn either object into a primitive between its guard and copy. Array arguments return from the earlier Array.isArray arm. Thus the inner non-container branch and throw cannot execute. Only that repeated guard is exempt; invalid roots, absent fields, primitive path children, unsafe segments, copying and caller errors remain measured. The full function, both callers and container predicate are bound in this source. The proof assumes standard native predicates and unchanged module-private code.",
		counters: [
			{
				metric: "branches",
				name: "a checked path-copy value is no longer a container",
				arm: 0,
				start: {
					line: 360,
					column: 2,
				},
				end: {
					line: 360,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "repeat rejection of a checked path-copy container",
				start: {
					line: 360,
					column: 25,
				},
				end: {
					line: 360,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-reorder-equal-lengths",
		file: "packages/core/src/json-changes/diff.ts",
		sha256: "a9e3bdd32fb5506a8b30ab04529409174e081c2e67cd6267d7f6bcb3f7b0b28d",
		dependencies: [
			{
				file: "packages/core/src/json.ts",
				sha256: "dbf0a7363a4d84b6bca1fa3e4cf12c37b70482efa2a6618c67e571609a55b3d0",
			},
		],
		reason:
			"The sole private reorder caller checks before.length === after.length in walkDiff. Its following equalJson checks only inspect ordinary immutable data and do not change either array. The same two arrays then enter reorder synchronously. Therefore the repeated unequal-length guard and return cannot execute. Different array lengths still exercise arrayRegion and remain measured. The complete planner and its local callers are bound. This proof applies to the documented immutable JSON revision trees with ordinary dense arrays and ordinary data properties. It assumes standard native Array, Map and arithmetic behavior. Proxy traps, getters that mutate the input, replaced built-ins and reflective calls to module-private helpers are outside this argument. Raw counters remain recorded.",
		counters: [
			{
				metric: "branches",
				name: "a reorder call receives unequal array lengths",
				arm: 0,
				start: {
					line: 272,
					column: 1,
				},
				end: {
					line: 272,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "return from a repeated reorder length check",
				start: {
					line: 272,
					column: 37,
				},
				end: {
					line: 272,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-semantic-nonempty-regions",
		file: "packages/core/src/json-changes/diff.ts",
		sha256: "a9e3bdd32fb5506a8b30ab04529409174e081c2e67cd6267d7f6bcb3f7b0b28d",
		dependencies: [
			{
				file: "packages/core/src/json.ts",
				sha256: "dbf0a7363a4d84b6bca1fa3e4cf12c37b70482efa2a6618c67e571609a55b3d0",
			},
		],
		reason:
			"arrayRegion is the only semanticAnchors caller. It returns before planning when either remaining size is zero. All region endpoints come from whole-array bounds or monotone in-range matches from positional, subsequence, identity, greedy or semantic planners. Prefix and suffix removal cannot cross those bounds. The two native slices passed to semanticAnchors therefore each have positive length. Its empty-input arm and return cannot execute. Empty arrays, insertions, removals and empty gaps remain measured at the earlier region guards. The complete planner and its local callers are bound. This proof applies to the documented immutable JSON revision trees with ordinary dense arrays and ordinary data properties. It assumes standard native Array, Map and arithmetic behavior. Proxy traps, getters that mutate the input, replaced built-ins and reflective calls to module-private helpers are outside this argument. Raw counters remain recorded.",
		counters: [
			{
				metric: "branches",
				name: "an admitted semantic region has an empty side",
				arm: 0,
				start: {
					line: 64,
					column: 1,
				},
				end: {
					line: 64,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "return from an empty private semantic region",
				start: {
					line: 64,
					column: 38,
				},
				end: {
					line: 64,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-identity-nonempty-tail",
		file: "packages/core/src/json-changes/diff.ts",
		sha256: "a9e3bdd32fb5506a8b30ab04529409174e081c2e67cd6267d7f6bcb3f7b0b28d",
		reason:
			"identityAnchors first builds nonempty index lists from its valid before range. A zero match count returns before the tail builder, and excessive counts return to the greedy planner. On the remaining path positive count proves at least one after position has one index candidate. The nested loop visits that candidate and lowerBound returns an integer from zero through the current values length. Both values and tails assign that same slot, beginning with slot zero, so the arrays stay dense and nonempty. Reading the final tails element cannot be undefined. Only this nullish fallback is exempt; zero matches, absent positions, greedy fallback and reconstruction remain measured. The complete planner and its local callers are bound. This proof applies to the documented immutable JSON revision trees with ordinary dense arrays and ordinary data properties. It assumes standard native Array, Map and arithmetic behavior. Proxy traps, getters that mutate the input, replaced built-ins and reflective calls to module-private helpers are outside this argument. Raw counters remain recorded.",
		counters: [
			{
				metric: "branches",
				name: "a positive identity match count builds no tail",
				arm: 1,
				start: {
					line: 180,
					column: 15,
				},
				end: {
					line: 180,
					column: 46,
				},
			},
		],
	},
	{
		id: "read-first-line-part",
		file: "packages/durable/src/tools/read.ts",
		sha256: "4931f15897ffdeb024e6b86897b70e2f0e1e029ac5147d7518133352634ae197",
		dependencies: [],
		reason:
			"The private readText helper obtains head either from the empty string literal or its private prefix helper. prefix initializes a string, appends TextDecoder string results, and returns a string. Native split on the nonempty newline separator always returns at least one string, including an empty head or a leading newline. Its first element cannot be nullish. Only the first-line split fallback in the integral-offset truncation path is exempt. Fractional offsets, empty files, newline boundaries, short reads, truncation and diagnostic output remain measured. The complete helper, string producer and caller are bound. This assumes standard String and TextDecoder behavior, not modified native methods.",
		counters: [
			{
				metric: "branches",
				name: "a string split on newline has no first line",
				arm: 1,
				start: {
					line: 110,
					column: 53,
				},
				end: {
					line: 110,
					column: 82,
				},
			},
		],
	},
	{
		id: "sqlite-initial-schema-version",
		file: "packages/durable/src/storage/sqlite/migrations.ts",
		sha256: "3618ff18caebedc7598a5a14630f8b63b205c6689d58f7c9850bb9690ef2c0a5",
		dependencies: [
			{
				file: "packages/durable/src/storage/sqlite/schema.ts",
				sha256: "0b95c73cf96a2707bb7aac49846b6dab2021760ca56b90ae6130eee62a5d0dc5",
			},
		],
		reason:
			"At module initialization SQLITE_MIGRATIONS is assigned the result of the synchronous createSqliteMigrations call. Every successful call returns a fresh three-element array literal whose final object has the numeric own version property 3. The next module statement reads that final object and version before any await, caller callback or external module access can intervene. The hash-bound default schema contains plain own string fields; construction has no asynchronous yield. The exported array may be mutated after module evaluation, but this already-computed constant is not recomputed. Therefore its zero-version nullish fallback has no execution path. Only that fallback is exempt. Custom schemas, migration errors, no-op application, upgrades and all migration statements stay measured. This assumes standard Array.at and ordinary module evaluation without replaced native prototypes.",
		counters: [
			{
				metric: "branches",
				name: "initial migration array has no final version",
				arm: 1,
				start: {
					line: 140,
					column: 45,
				},
				end: {
					line: 140,
					column: null,
				},
			},
		],
	},
	{
		id: "native-watch-explicit-event-flag",
		file: "packages/durable/src/environments/node-watch.ts",
		sha256: "b6ba764cae3811dc91755a27afd6a74abbbd195277d99aea4f9c934260768549",
		reason:
			"NodeFileWatcher's JavaScript-private event method has one call site, the callback installed by its private install method. That call always supplies a second argument computed by name === null. Strict equality produces a boolean for every callback value, including an absent or malformed filename, and cannot produce undefined. The event method's default-argument expression therefore has no caller. Only that default counter is exempt. Both known and unknown filenames, in-scope and unrelated events, stopped watchers, debouncing and polling remain measured. The complete class is hash-bound, including the private method and its sole caller. JavaScript private fields prevent an external caller from invoking that method with an omitted argument. This argument assumes ordinary JavaScript execution and unmodified loaded source.",
		counters: [
			{
				metric: "branches",
				name: "native event call omits its computed filename flag",
				arm: 0,
				start: {
					line: 174,
					column: 22,
				},
				end: {
					line: 174,
					column: 49,
				},
			},
		],
	},
	{
		id: "completions-single-grammar-close",
		file: "packages/ai/src/api/openai/completions.ts",
		sha256: "e294e46ca030361a92b743cc77f72b8e70926acf45205e5b10ace54f86439ce5",
		dependencies: [
			{
				file: "packages/ai/src/api/shared/constrained-sampling.ts",
				sha256: "bbdf0d1295ddb5a772e11912d934d2efc8f9e6e9e9c79fac0c7fc040b303ad82",
			},
		],
		reason:
			"Each custom-input state creates a private grammar buffer with closed false. Streaming only appends input; the Chat Completions adapter has one closer call, in finalization. The state is removed from the private map before calling that closer, with no callback or await between lookup, deletion and closing. The helper returns a string whenever its buffer is not already closed; finalInput is undefined, so no other successful return is possible. A duplicated public ToolCall object now fails at its second state lookup before it can close the buffer again. That exposed-partial case is exercised through the public stream API; it is not excluded. Only the finalizer test arm for an undefined closing delta is exempt. The complete adapter and grammar helper bind all buffer construction, writes, appends, consumers and close calls. Public partial replacement, malformed input, duplicate blocks and actual closing events remain measured. The argument assumes the declared content variants and standard collection, string and JSON intrinsics; no private state or buffer is exposed to callers.",
		counters: [
			{
				metric: "branches",
				name: "the single grammar finalizer returns no closing delta",
				arm: 1,
				start: {
					line: 363,
					column: 6,
				},
				end: {
					line: 364,
					column: null,
				},
			},
		],
	},
	{
		id: "anthropic-strict-error-inheritance",
		file: "packages/ai/src/api/anthropic/messages.ts",
		sha256: "dfc886dbf9455bca881b65622224a35ceff339bcf4f6d3666430cc8b54168efc",
		dependencies: [
			{
				file: "node_modules/@anthropic-ai/sdk/package.json",
				sha256: "c3394c90ff560d37c1b3f4570f0e363c77569be481cf2862829af410f6b4ad70",
			},
			{
				file: "node_modules/@anthropic-ai/sdk/index.mjs",
				sha256: "04d36a885d084b2e8fbe5bd05b8cd79b41077749be7b066d7756da8df1ad7601",
			},
			{
				file: "node_modules/@anthropic-ai/sdk/client.mjs",
				sha256: "d33d569f640c442d78629f9b22de7ee5343afc83f7a5ede0abcb39f49213a804",
			},
			{
				file: "node_modules/@anthropic-ai/sdk/core/error.mjs",
				sha256: "d5d759e66815e4806f0418d1ee493724e3dd2949f76604e90f60cccef0fef0b9",
			},
		],
		reason:
			"The strict-tool fallback is admitted only by mayDowngrade after error instanceof Anthropic.APIError succeeds. The bound SDK package maps its ESM entry to index.mjs, which exports Anthropic from client.mjs. That class inherits BaseAnthropic.APIError, assigned from core/error.mjs; APIError extends AnthropicError, which extends the native Error. With standard instanceof and unchanged Error and SDK prototypes/exports, a value admitted by APIError must also be an Error. No error reassignment or prototype change occurs between the admission and diagnostic. Only the non-Error formatting arm is exempt. Actual request rejection, strict-limit detection, downgrade retries and diagnostic emission remain measured. The complete owner and the four SDK entry, binding, class and package files are hash-bound. A dependency update invalidates the proof rather than relying on a remembered SDK hierarchy. Cross-realm plain errors do not satisfy this exact same-realm APIError check; altered intrinsics, custom Symbol.hasInstance or patched SDK class exports are outside the argument.",
		counters: [
			{
				metric: "branches",
				name: "an admitted strict-limit SDK error is not an Error",
				arm: 1,
				start: {
					line: 146,
					column: 24,
				},
				end: {
					line: 146,
					column: 79,
				},
			},
		],
	},
	{
		id: "delta-array-parent-key",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		dependencies: [],
		reason:
			"nodeFor is the sole constructor and writer of parentKind and parentKey. Its root caller supplies no parent. Its only child caller is publicValue, which always supplies a string object key or numeric array key. It assigns kind zero for a root or a string parent key, and assigns the array kinds one and two for numeric child keys. The locate string-key guard is after the kind-zero branch has returned. Neither field is subsequently written. The array case therefore cannot have a string key. Only that arm and its return statement are exempt. Detached handles, inserted elements, moves and every real lookup remain measured. The complete tracker binds all construction, writes and callers; private nodes do not escape the declared public API. The argument assumes the documented ordinary immutable acyclic JSON tree and standard JavaScript intrinsics.",
		counters: [
			{
				metric: "branches",
				name: "an array child has a string parent key",
				arm: 0,
				start: {
					line: 546,
					column: 1,
				},
				end: {
					line: 546,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "an array child skips a string parent key",
				start: {
					line: 546,
					column: 30,
				},
				end: {
					line: 546,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-raw-array-layout",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		dependencies: [
			{
				file: "packages/core/src/json-changes/array-layout.ts",
				sha256: "714f9863173acb29fa4d5653cac12a6f6533e3ed4318f5bd711a5316794cfd21",
			},
		],
		reason:
			"rawAt has two callers. locate initializes the parent slots before indexOf and rawAt. arrayOperations calls rawAt only for a nonempty region of a node in the private dense map. Such a node obtained its slots either in locateDense or in emit own-array collection before it entered that map. No callback, await or slot-clearing operation intervenes before these reads. An absent layout is therefore impossible at rawAt. Only its absent-layout arm and direct-base return are exempt. Empty regions, structural edits and actual entry lookup stay measured. Both the complete tracker and layout are bound, including layout initialization, dense-map producers, all callers and cleanup. The documented immutable strict JSON tree, ordinary enumerable data fields, unchanged intrinsics and non-reentrant comparators/coercions are assumed.",
		counters: [
			{
				metric: "branches",
				name: "raw array lookup has no layout",
				arm: 0,
				start: {
					line: 258,
					column: 1,
				},
				end: {
					line: 258,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "raw array lookup returns without a layout",
				start: {
					line: 258,
					column: 18,
				},
				end: {
					line: 258,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-open-active-contexts",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		dependencies: [],
		reason:
			"register puts only a previous unfinished latest scope into the private active WeakRef set. Preparation, abort, failed preparation and stale cleanup call close and releaseContext, synchronously removing their scope reference from that set. A prepared candidate is closed before being returned to its caller. Consequently a surviving dereferenced scope different from the adopted scope is still open during the active-set loop. The first status comparison must be true; the prepared comparison is never evaluated and the outer false arm cannot execute. Only those two branch arms are exempt. Competing drafts, prepared candidates, abort, collection and adoption remain measured. The entire tracker binds every registration, status write, cleanup, set mutation and caller. The argument assumes standard collection/WeakRef intrinsics and the documented ordinary immutable JSON data domain, without reentrant accessors or comparator/coercion callbacks.",
		counters: [
			{
				metric: "branches",
				name: "an active competing context is neither open nor prepared",
				arm: 1,
				start: {
					line: 1292,
					column: 3,
				},
				end: {
					line: 1292,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "an active competing context needs a prepared-state comparison",
				arm: 1,
				start: {
					line: 1292,
					column: 7,
				},
				end: {
					line: 1292,
					column: 75,
				},
			},
		],
	},
	{
		id: "delta-transaction-mode",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		dependencies: [],
		reason:
			"Only beginChange constructs Transaction, passing a new scope with replacement false. prepareReplace directly constructs its candidate and never constructs a Transaction. The replacement flag is assigned only at scope creation and never changes. Transaction.prepare therefore cannot take its replacement arm. Only the false branch arm of the nonreplacement test is exempt. Replacement preparation, ordinary edits, no-op revisions and preparation errors stay measured. The complete tracker binds both construction paths and all writes; the private Transaction and Scope are not exported.",
		counters: [
			{
				metric: "branches",
				name: "a transaction is a replacement scope",
				arm: 1,
				start: {
					line: 1186,
					column: 3,
				},
				end: {
					line: 1186,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-replacement-current-revision",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		dependencies: [],
		reason:
			"replacementBase is called only by ensureOperations during synchronous prepareReplace. A fresh scope captures the current tracker revision, then is prepared without a callback, await or adoption between creation and this comparison. Its captured revision cannot differ there. Only the stale branch of that comparison is exempt. The separate stale candidate and competing draft checks remain measured. The complete tracker binds the method, sole caller, constructors and revision writes. The method and Scope are absent from the public Tracker interface; forged scopes and reflective calls to undeclared implementation methods are outside this proof. Root data must satisfy the documented ordinary immutable JSON contract and JavaScript intrinsics must be unchanged.",
		counters: [
			{
				metric: "branches",
				name: "a fresh replacement observes a changed revision",
				arm: 1,
				start: {
					line: 1248,
					column: 9,
				},
				end: {
					line: 1248,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-insertion-plan-spans",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		dependencies: [
			{
				file: "packages/core/src/json-changes/array-layout.ts",
				sha256: "714f9863173acb29fa4d5653cac12a6f6533e3ed4318f5bd711a5316794cfd21",
			},
		],
		reason:
			"The private ArrayLayout insertionRuns planner emits half-open span-index intervals containing only insert spans. The tracker obtains plan and spans from the same cached layout with no structural write or callback between those reads and iteration. Every index in each emitted interval therefore addresses an insert span. Only the noninsert arm inside that interval is exempt. Base spans outside insertion intervals, multiple insert sources, structural edits and operation limits remain measured. Both whole modules bind the range producer, cache invalidation and all consumers. The layout instance and its spans do not escape the declared tracker API. The documented immutable ordinary JSON data contract, non-reentrant comparators/coercions and standard intrinsics are assumed.",
		counters: [
			{
				metric: "branches",
				name: "an insertion interval contains a noninsert span",
				arm: 1,
				start: {
					line: 968,
					column: 4,
				},
				end: {
					line: 970,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-unordered-plan-permutation",
		file: "packages/core/src/json-changes/array-layout.ts",
		sha256: "714f9863173acb29fa4d5653cac12a6f6533e3ed4318f5bd711a5316794cfd21",
		dependencies: [
			{
				file: "packages/core/src/json-changes/tracker.ts",
				sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
			},
		],
		reason:
			"This permutation test runs only after orderedRemovals returns undefined. For valid internally constructed base spans, lengths are positive integers and retained base indices are distinct and in range. Rejection by orderedRemovals therefore requires either a reversed span of length greater than one or a following base span starting at or before the preceding end. Either case places a later retained index before an earlier one. The retained sequence is not ascending, whereas sorted lists the same retained indices in ascending order. Their some-differs test must be true. Only that false arm is exempt. Ordered removals and actual permutations remain measured. The complete layout and tracker bind every span construction and mutation, sorting and deduplication. The layout is internal, has no package export and is owned by the tracker. Arbitrary malformed internal Span values, mutated retained roots and reentrant draft mutation/settlement from comparators or coercions are outside the documented domain.",
		counters: [
			{
				metric: "branches",
				name: "an unordered valid layout needs no permutation",
				arm: 1,
				start: {
					line: 325,
					column: 3,
				},
				end: {
					line: 328,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-readded-base-keys",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		dependencies: [],
		reason:
			"The readded set has one insertion site: the object setter adds a key only after hasDeletion and Object.hasOwn of the unchanged node base both succeed. Deleting the key removes its readded entry; no other path adds an entry. The base is immutable by the documented ownership contract, and there is no callback or await between preparation and this check. Every readded key thus remains an own base key. Only the false arm in the readded-deletion loop is exempt. Inserted then deleted keys go through the separate deleted set and remain measured, as do real delete/reinsert operations. The complete tracker binds the insertion, deletion, unchanged base ownership and every caller. Ordinary enumerable JSON data properties and standard intrinsics are assumed.",
		counters: [
			{
				metric: "branches",
				name: "a readded key is absent from its immutable base",
				arm: 1,
				start: {
					line: 998,
					column: 3,
				},
				end: {
					line: 998,
					column: null,
				},
			},
		],
	},
	{
		id: "completions-private-cache-content",
		file: "packages/ai/src/api/openai/completions-request.ts",
		sha256: "d7416e0908101db3b63b3e3a9684c69bd4cdac5d6fcbb25ee63bc20e5411cac8",
		dependencies: [
			{
				file: "packages/ai/src/api/openai/completions-messages.ts",
				sha256: "816f5c3830b76cf5995aea73efdeecd0905840e941261d3f086b6dd339395307",
			},
			{
				file: "packages/ai/src/api/shared/transform-messages.ts",
				sha256: "313a5a18a6ef68ec6a82293a51eb094eeb0c2569e2c49fe33628ad6b582c93e8",
			},
		],
		reason:
			"The cache marker is private and receives only newly converted messages before the request body escapes. System, developer, user and tool content is a string or native array. A converted assistant is retained only with nonempty text/array content or tool calls. An assistant with null content therefore has tool calls; transformMessages ensures that every such call has a later real or synthetic tool result before the next user/assistant boundary and at the transcript end. convertMessages makes every tool result a nonempty text string, using an explicit placeholder for empty or image-only results. During the reverse scan, that later result is cache-marked successfully and stops the scan before the null assistant. Neither the instruction lookup nor the reverse scan can pass null/undefined/nonarray content to markCache. Only the false array-check arm after the string case is exempt. Image-only user arrays can fail to supply a text marker and remain measured. All producer, grouping, placeholder and caller code is hash-bound. This argument covers ordinary declared transcript records and JSON arguments with standard collection intrinsics; changing getters, proxies and user-defined serialization callbacks are outside its scope.",
		counters: [
			{
				metric: "branches",
				name: "completions private cache content",
				arm: 1,
				start: {
					line: 55,
					column: 1,
				},
				end: {
					line: 63,
					column: null,
				},
			},
		],
	},
	{
		id: "completions-reasoning-detail-pairs",
		file: "packages/ai/src/api/openai/completions.ts",
		sha256: "e294e46ca030361a92b743cc77f72b8e70926acf45205e5b10ace54f86439ce5",
		dependencies: [],
		reason:
			"The outer merge condition admits only matching reasoning.text pairs or matching reasoning.summary pairs. If its inner text-pair condition is false, the already-admitted pair must be summary/summary, so the else-if summary condition cannot be false. No callback, await or discriminant write occurs between those checks; preceding string concatenation uses ordinary strings. The previous entry is a private spread copy. Only that contradictory false arm is exempt. Both detail types, encrypted entries, changing detail types and all actual merging remain measured. The complete merge and callers are source-bound; native data properties and standard primitives are assumed.",
		counters: [
			{
				metric: "branches",
				name: "completions reasoning detail pairs",
				arm: 1,
				start: {
					line: 100,
					column: 2,
				},
				end: {
					line: 101,
					column: null,
				},
			},
		],
	},
	{
		id: "oauth-native-request-target",
		file: "packages/ai/src/auth/oauth/callback-server.ts",
		sha256: "85d096c02957b31f798bd5b778ba0ee56741ce6a9b0c4cdffd06cdadeacbc653",
		dependencies: [],
		reason:
			"The private callback handler is called only by the Node HTTP server created in this module. Its IncomingMessage is constructed by the native HTTP/1 parser, which provides a string request target before emitting the request event. An absent or invalid target is rejected by that parser instead of becoming a callback request. Neither the handler nor its caller changes request.url before reading it, and the server/request objects are not exposed to the application. The nullish route fallback therefore has no request produced by supported Node HTTP parsing. Only that arm is exempt. Wrong routes, methods, state, duplicate callbacks, provider errors, exchanges and server shutdown remain measured. The proof assumes the supported native Node server and unchanged HTTP/Object intrinsics; fabricated IncomingMessage objects are outside its scope.",
		counters: [
			{
				metric: "branches",
				name: "oauth native request target",
				arm: 1,
				start: {
					line: 45,
					column: 22,
				},
				end: {
					line: 45,
					column: 42,
				},
			},
		],
	},
	{
		id: "repaired-streaming-json-null-result",
		file: "packages/ai/src/utils/json-parse.ts",
		sha256: "bf8d1daedf82d9721dab35e4ef262ef64145fc757cae031eb7056a3257fcefab",
		dependencies: [
			{
				file: "node_modules/partial-json/dist/index.js",
				sha256: "23f750aa1170c830b7ef180135852317886cc58ce7d2597e5eeee044539072c7",
			},
			{
				file: "node_modules/partial-json/dist/options.js",
				sha256: "779b2aded6d4e2ec6171ea9d5d5d97551e8c3258b6e78a01d2e9fc6235865b36",
			},
			{
				file: "node_modules/partial-json/package.json",
				sha256: "42b3ae6c99ec959249f8eb4d3da7fdb44ec1f96ec627fa7f9ca5487a4e80963f",
			},
		],
		reason:
			"The third parser call runs only after partial-json rejects the original string. In the bound partial-json implementation, top-level objects and arrays return objects/arrays, quoted values return strings, literal/number paths return their native primitive, and no successful path returns undefined. A null result requires a leading null token or prefix, or a native JSON.parse result of null. repairJson changes only escapes and control characters within quoted strings; it cannot change the first non-whitespace token outside a string. Any repaired input that can return top-level null therefore already has that same leading null token/prefix in the original, for which the preceding partial-json call would return null rather than throw. The third-call nullish fallback is contradictory. Only that arm is exempt. First-call nullish partial results, repaired strings, malformed input and parser failures remain measured. The argument binds the complete repair code, dependency parser, options and package entry mapping, and assumes standard JSON/string intrinsics and unchanged module exports.",
		counters: [
			{
				metric: "branches",
				name: "repaired streaming json null result",
				arm: 1,
				start: {
					line: 82,
					column: 11,
				},
				end: {
					line: 82,
					column: null,
				},
			},
		],
	},
	{
		id: "anthropic-final-block-variants",
		file: "packages/ai/src/api/anthropic/messages.ts",
		sha256: "dfc886dbf9455bca881b65622224a35ceff339bcf4f6d3666430cc8b54168efc",
		dependencies: [
			{
				file: "packages/ai/src/types.ts",
				sha256: "016b834aebfd20bc66176805e1c7fc68a553bf8977e8abaa3dd8767ab7713b52",
			},
		],
		reason:
			"The content-block-stop handler obtains a nonempty private slot and tests its block for text, then thinking, then toolCall. The declared StreamingBlock and public AssistantMessage content union contain exactly those three variants, and slot creation constructs only those variants. With ordinary supported union values, failing the first two discriminants implies the third. No callback or await occurs between these else-if checks. Only the false third-variant arm is exempt. Unknown provider wire block kinds, missing slots and all three real block kinds remain measured. The complete slot creation/handler and public content union are hash-bound. Public edits that retain a declared variant are covered by the argument; setting an undeclared type or replacing shared class/intrinsic behavior is outside it.",
		counters: [
			{
				metric: "branches",
				name: "anthropic final block variants",
				arm: 1,
				start: {
					line: 264,
					column: 99,
				},
				end: {
					line: 268,
					column: null,
				},
			},
		],
	},
	{
		id: "completions-final-block-variants",
		file: "packages/ai/src/api/openai/completions.ts",
		sha256: "e294e46ca030361a92b743cc77f72b8e70926acf45205e5b10ace54f86439ce5",
		dependencies: [
			{
				file: "packages/ai/src/types.ts",
				sha256: "016b834aebfd20bc66176805e1c7fc68a553bf8977e8abaa3dd8767ab7713b52",
			},
		],
		reason:
			"The final content loop checks each block for text, then thinking, then toolCall. The declared public AssistantMessage content union and the local blocks array contain exactly those variants, so the final conditional cannot be false after the first two are false. No callback or await occurs between the else-if checks. Only the false third-variant arm is exempt. Public replacement with any declared content variant, partial mutation, empty streams, text, thinking and both tool-input forms remain measured. The complete producer/finalizer and public union are hash-bound. Undeclared discriminants supplied by bypassing the content contract and replaced class/intrinsic behavior are outside this proof.",
		counters: [
			{
				metric: "branches",
				name: "completions final block variants",
				arm: 1,
				start: {
					line: 357,
					column: 4,
				},
				end: {
					line: 367,
					column: null,
				},
			},
		],
	},
	{
		id: "anthropic-result-loop-discriminator",
		file: "packages/ai/src/api/anthropic/request.ts",
		sha256: "e72ed5e49ba2314eafd60199934f7e8d8b037cf3035bafefeb79ea7781d49338",
		reason:
			"The first grouped-result iteration is entered by the enclosing switch only after the same ordinary message record has role toolResult. Every later iteration is entered only after the immediately preceding do-while condition verifies that the next in-range record has that role. Between either discriminator check and the repeated check at the top of the body there is no await, callback, array write or role write. The inner non-tool-result break and its branch therefore have no supported ordinary transcript input. Processing may call helpers or maps later in the body; the next iteration still rechecks the next record before entry. Both the break statement and its taken arm are exempt. Empty histories, adjacent and separated tool results, images, errors and neighboring roles remain measured. The complete loop and all its callers in this module are hash-bound. This proof assumes ordinary native transcript arrays and data properties with stable reads during synchronous checks; it does not cover proxies or accessors that change the role on consecutive reads.",
		counters: [
			{
				metric: "statements",
				name: "a grouped tool-result body breaks on a role already verified before entry",
				start: {
					line: 215,
					column: 39,
				},
				end: {
					line: 215,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "a grouped tool-result body receives a different role with no intervening write or callback",
				arm: 0,
				start: {
					line: 215,
					column: 5,
				},
				end: {
					line: 215,
					column: null,
				},
			},
		],
	},
	{
		id: "completions-result-loop-discriminator",
		file: "packages/ai/src/api/openai/completions-messages.ts",
		sha256: "816f5c3830b76cf5995aea73efdeecd0905840e941261d3f086b6dd339395307",
		reason:
			"The first grouped-result iteration is entered by the enclosing switch only after the same ordinary message record has role toolResult. Every later iteration is entered only after the immediately preceding do-while condition verifies that the next in-range record has that role. Between either discriminator check and the repeated check at the top of the body there is no await, callback, array write or role write. The inner non-tool-result break and its branch therefore have no supported ordinary transcript input. Processing may call helpers or maps later in the body; the next iteration still rechecks the next record before entry. Both the break statement and its taken arm are exempt. Empty histories, adjacent and separated tool results, images, errors and neighboring roles remain measured. The complete loop and all its callers in this module are hash-bound. This proof assumes ordinary native transcript arrays and data properties with stable reads during synchronous checks; it does not cover proxies or accessors that change the role on consecutive reads.",
		counters: [
			{
				metric: "statements",
				name: "a grouped tool-result body breaks on a role already verified before entry",
				start: {
					line: 262,
					column: 39,
				},
				end: {
					line: 262,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "a grouped tool-result body receives a different role with no intervening write or callback",
				arm: 0,
				start: {
					line: 262,
					column: 5,
				},
				end: {
					line: 262,
					column: null,
				},
			},
		],
	},
	{
		id: "retry-error-message-presence",
		file: "packages/ai/src/utils/retry.ts",
		sha256: "940298a426d158b650479d43c8625583467042a216ce8cfa76f81b1ae2db5900",
		reason:
			"retryAssistantCall reaches the scheduled-retry block only after isRetryableAssistantError returns true. That predicate requires a nonempty errorMessage before matching the built-in regular expressions. No await, user callback or message write occurs between the successful predicate and the repeated errorMessage read. Incrementing the local numeric attempt cannot change the response. The Unknown error fallback therefore cannot execute for an ordinary AssistantMessage record. Only that binary-expression arm is exempt. Missing and empty messages, terminal quota errors, ordinary transient errors, callback failures, cancellation and retry exhaustion remain measured. Both the predicate and the retry loop are in this hash-bound source. Public message mutation across awaits remains supported; changing getters, proxies or replaced RegExp intrinsics are outside the argument.",
		counters: [
			{
				metric: "branches",
				name: "a retry admitted by a nonempty error message has an empty message before any callback",
				arm: 1,
				start: {
					line: 156,
					column: 23,
				},
				end: {
					line: 156,
					column: null,
				},
			},
		],
	},
	{
		id: "memory-document-ownership",
		file: "packages/durable/src/storage/memory.ts",
		sha256: "fef2332a0261e9e8fee10043fc79a0c63e7e9a2811c400b554240a24fa3db96c",
		reason:
			"Every private document-row insertion calls claim for the same ID synchronously, and neither the document map nor claims map has a deletion or clear operation. Existing rows therefore always have a document claim. prepareCommit detaches and seals writes, then validates claims before preparing document actions. A create action whose ID already has a row is rejected by that earlier immutable-ID check, before prepareDocuments can inspect the row. There is no await or external callback between those checks. Applying previously prepared commits out of order can replace a row but still records its matching claim; it cannot break this implication. Only the later duplicate-row branch and its throw are exempt. Duplicate IDs, mixed record types, duplicate commands, atomic refusal and accepted-prefix receipts remain measured. The whole source binds all row and claim writes. The argument assumes ordinary supported record data and standard Map and object intrinsics.",
		counters: [
			{
				metric: "branches",
				name: "a duplicate document creation reaches the later row check after claim validation",
				arm: 0,
				start: {
					line: 321,
					column: 3,
				},
				end: {
					line: 321,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "the later duplicate-document-row check throws after claim validation",
				start: {
					line: 321,
					column: 36,
				},
				end: {
					line: 321,
					column: null,
				},
			},
		],
	},
	{
		id: "memory-live-document-bases",
		file: "packages/durable/src/storage/memory.ts",
		sha256: "fef2332a0261e9e8fee10043fc79a0c63e7e9a2811c400b554240a24fa3db96c",
		dependencies: [
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
		],
		reason:
			"Supported document creation requires a base; resolved copies also construct a base. Row insertion records that base at the same sequence as createdAt. Rewindable rows only append revisions, so every point at which such a row is alive includes its original base. Current-only rows may replace revisions with a new base, and clear revisions only while also setting retiredAt. Retired current reads return before materialization, and every historical read of a current-only row rejects before inspecting revisions. A readable row must therefore have a base. The same invariant means an existing nonretired row has a final revision when preparing a delta; a new creation cannot be a delta under the StorageWrite contract, and retired rows are refused earlier. Only the missing-final-revision arm and throw, and the missing-materialization-base arm and throw, are exempt. Version transitions and a stale prepared delta applied after a newer base can still fail the separate version check and stay measured. Out-of-order prepared application does not remove the original base from a rewindable row or make a retired current-only row readable. The complete source and document/write contracts are hash-bound. This proof assumes supported record variants, ordinary JSON data and standard intrinsics; it does not exempt corrupt persisted-data checks in other backends.",
		counters: [
			{
				metric: "branches",
				name: "an existing nonretired memory document has no revision before a delta",
				arm: 0,
				start: {
					line: 324,
					column: 4,
				},
				end: {
					line: 324,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "an existing nonretired memory document rejects a delta with no revision",
				start: {
					line: 324,
					column: 19,
				},
				end: {
					line: 324,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "a readable memory document has no retained base",
				arm: 0,
				start: {
					line: 647,
					column: 2,
				},
				end: {
					line: 647,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "a readable memory document rejects an absent retained base",
				start: {
					line: 647,
					column: 33,
				},
				end: {
					line: 647,
					column: null,
				},
			},
		],
	},
	{
		id: "memory-write-variants",
		file: "packages/durable/src/storage/memory.ts",
		sha256: "fef2332a0261e9e8fee10043fc79a0c63e7e9a2811c400b554240a24fa3db96c",
		dependencies: [
			{
				file: "packages/durable/src/types.ts",
				sha256: "e237d13d9a9429ba5e24b7742490785eeb0cf36f21e648b986a275d2f6794b2a",
			},
		],
		reason:
			"StorageWrite is a closed union of eight command variants. resolveCopies converts document.copy to document.create and retains only the other declared variants. The private row dispatcher handles all seven remaining type literals before its exhaustive never case. No supported resolved command can enter that default case. Only the switch default arm and its two statements are exempt. Every declared command, copy resolution, ownership refusal and publication remain measured. This proof binds both the dispatcher/resolver and the complete StorageWrite contract. Commands with an undeclared type supplied by bypassing the TypeScript contract are outside its scope; malformed serialized commands remain checked by their backend parsers.",
		counters: [
			{
				metric: "branches",
				name: "a supported resolved memory write reaches the exhaustive default",
				arm: 7,
				start: {
					line: 344,
					column: 2,
				},
				end: {
					line: 410,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "an exhaustive memory write is assigned to never",
				start: {
					line: 407,
					column: 29,
				},
				end: {
					line: 407,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "an exhaustive memory write returns from the default",
				start: {
					line: 408,
					column: 4,
				},
				end: {
					line: 408,
					column: null,
				},
			},
		],
	},
	{
		id: "anthropic-private-cache-content",
		file: "packages/ai/src/api/anthropic/request.ts",
		sha256: "e72ed5e49ba2314eafd60199934f7e8d8b037cf3035bafefeb79ea7781d49338",
		reason:
			"conversation constructs its output messages privately and applies the cache marker before returning them. Every user message it appends has either a string or a nonempty native array: filtered user content contributes only text and image blocks, while grouped tool results start with at least one tool_result and can append only text and images. Every appended system message has a nonempty locally created array containing only text, tool_addition and tool_removal blocks. The cache block is entered only for one of those user or system messages. Thus its nonstring content must be an array, and the last block must exist with one of the five allowed types. The nonarray arm and the disallowed-or-absent-final-block arm cannot execute. Only those two branch arms are exempt. Empty transcripts, filtered user content, assistant endings, text-only messages, image/tool blocks, tool changes and disabled caching remain measured. No caller receives these private output arrays before the checks. The whole constructor and every output write are hash-bound; the proof assumes supported transcript data and standard array and string intrinsics, without replaced collection methods.",
		counters: [
			{
				metric: "branches",
				name: "private nonstring cached content is not an array",
				arm: 1,
				start: {
					line: 238,
					column: 114,
				},
				end: {
					line: 243,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "private cached content has no permitted final block",
				arm: 1,
				start: {
					line: 241,
					column: 3,
				},
				end: {
					line: 242,
					column: null,
				},
			},
		],
	},
	{
		id: "binary-reader-regular-file-kind",
		file: "packages/durable/src/environments/node-files.ts",
		sha256: "3555de20897a67d92eea8788e6b3f98ae1c607dfe66504f95971693164831e68",
		reason:
			"FileBytes is private and is constructed only by openBytes after openRegular has required handle.stat().isFile(). Its handle is private and never returned or replaced. FileBytes.info stats that same open native file, whose file kind cannot change when its pathname is renamed, replaced or unlinked. Concurrent close makes stat reject; it does not return a different file kind. Consequently describeFile always returns a file description on a successful stat, and the absent-description guard and throw cannot execute for this reader. Only those two counters are exempt; rejecting special files during acquisition, read errors, metadata, cancellation and closure stay measured. The complete file binds both construction and inspection. A native FileHandle probe verifies that renaming, replacing and unlinking the pathname retain the opened file's identity and kind. This argument assumes native regular-file semantics and unmodified Node filesystem intrinsics, not fabricated FileHandle or Stats objects.",
		counters: [
			{
				metric: "branches",
				name: "a successfully stated regular binary reader has no file kind",
				arm: 0,
				start: {
					line: 141,
					column: 3,
				},
				end: {
					line: 141,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "a regular binary reader rejects an absent file description",
				start: {
					line: 141,
					column: 27,
				},
				end: {
					line: 141,
					column: null,
				},
			},
		],
	},
	{
		id: "catalog-generation-timestamp",
		file: "packages/ai/src/providers/all.ts",
		sha256: "86f9f46438a93df56d947f009dc600d2af1351ba36bf6ca85827ab96a6e93b2b",
		dependencies: [
			{
				file: "packages/ai/src/providers/data/.manifest.json",
				sha256: "baab76b20306b5f4c258f7519e7ba9b3e7ea1ab7e15023de474d14ecccdfbf34",
			},
		],
		reason:
			"The generation timestamp reader parses the generatedAt string in its statically imported private JSON manifest. The current hash-bound manifest contains a valid ISO timestamp; no caller receives or mutates that manifest. Native Date.parse therefore returns a finite number, and the NaN branch cannot execute with this shipped data. The verifier parses the bound manifest and checks the value rather than accepting the source argument alone. Only the invalid-date arm is exempt; model catalog lookup and the returned generation date remain measured. A manifest or reader edit invalidates the proof, including an ordinary future catalog regeneration. Replacing Date.parse is outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "the shipped catalog generation timestamp is invalid",
				arm: 0,
				start: {
					line: 61,
					column: 8,
				},
				end: {
					line: 61,
					column: null,
				},
			},
		],
	},
	{
		id: "kimi-native-json-credential-errors",
		file: "packages/ai/src/auth/oauth/kimi-coding.ts",
		sha256: "412f285418dacd8422a4d893423e8608851684483885b564e48f90382abba2c7",
		dependencies: [
			{
				file: "packages/ai/src/auth/oauth/device-http.ts",
				sha256: "d8c2695e5738c17ed61577516c0e3745d401eca239faf2706f017deda9de1c48",
			},
		],
		reason:
			"The private OAuth credential decoder receives a native Response.json result, which oauthJson restricts to a JSON object or null. Such values have no accessors, functions, cycles, BigInts or executable toJSON hooks. Missing or invalid fields cause the decoder's explicit Error, while its remaining operations are native finite-number checks, arithmetic, object construction, Date.now and JSON.stringify on that parsed value. All possible decoder throws are Error instances with standard intrinsics, so its non-Error diagnostic arm is unreachable. Refresh serializes the same object-or-null result; native JSON.stringify always returns a nonempty string, including null and empty objects, so the empty-serialized-text suffix arm is also unreachable. Actual malformed token responses, denied refreshes and retries stay measured. These two arms are exempt only for the native HTTP response contract; replacing the global fetch with a nonconforming response object or replacing JSON/Date intrinsics is outside the proof.",
		counters: [
			{
				metric: "branches",
				name: "a native Kimi JSON credential decode throws a non-Error",
				arm: 1,
				start: {
					line: 68,
					column: 41,
				},
				end: {
					line: 68,
					column: 96,
				},
			},
			{
				metric: "branches",
				name: "a parsed Kimi response serializes to empty text",
				arm: 1,
				start: {
					line: 120,
					column: 82,
				},
				end: {
					line: 120,
					column: 105,
				},
			},
		],
	},
	{
		id: "delta-dense-ancestor-paths",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		reason:
			"coveredByRegion is private and both callers pass a successful locate(node) result during synchronous emit. Node parent indices are assigned only by nodeFor and never rewritten. locate recursively locates the parent, then records a new path by appending exactly one segment; a detached child returns undefined and is not passed to coveredByRegion. A successful descendant location therefore implies that every ancestor has a cached path which is strictly shorter and is an exact prefix. preparedPath is assigned only by locate and cleared only after emission, when close releases the scope. Neither caller nor the ancestor loop mutates these private paths or invokes user callbacks. Thus the absent-or-not-shorter parent guard, prefix-mismatch assignment and break, and subsequent nonmatching-parent guard cannot execute. Only those three branch arms and four statements are exempt. A dirty element outside a dense region is reachable and stays measured, including the distant-outlier regression. This argument binds the complete tracker, constructors, parent writes, path cache writes and both callers. It assumes the documented immutable acyclic JSON-tree input contract, ordinary enumerable data properties and standard JavaScript intrinsics; externally mutated revisions, accessors and forged private nodes are outside it.",
		counters: [
			{
				metric: "branches",
				name: "a located descendant has an absent or non-shorter ancestor path",
				arm: 0,
				start: {
					line: 907,
					column: 2,
				},
				end: {
					line: 907,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "a located descendant skips an absent or non-shorter ancestor path",
				start: {
					line: 907,
					column: 55,
				},
				end: {
					line: 907,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "a located descendant differs from its ancestor path prefix",
				arm: 0,
				start: {
					line: 910,
					column: 3,
				},
				end: {
					line: 913,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "a located descendant records an ancestor prefix mismatch",
				start: {
					line: 911,
					column: 4,
				},
				end: {
					line: 911,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "a located descendant breaks on an ancestor prefix mismatch",
				start: {
					line: 912,
					column: 4,
				},
				end: {
					line: 912,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "a located descendant has a nonmatching ancestor path",
				arm: 0,
				start: {
					line: 914,
					column: 2,
				},
				end: {
					line: 914,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "a located descendant skips a nonmatching ancestor path",
				start: {
					line: 914,
					column: 16,
				},
				end: {
					line: 914,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-preparation-control-flow",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		reason:
			"ensureOperations has one caller, prepareCandidate, with two construction paths. Transaction.prepare assigns an operations array, including an empty array for an unchanged draft, before calling it; the initial truthy-array check returns immediately. prepareReplace instead creates a fresh unreleased replacement scope, marks it prepared and calls prepareCandidate without invoking external code. Consequently reaching ensureOperations after the cached-array check requires an unsettled replacement scope. Its settled throw and nonreplacement emit arm cannot execute. Candidate is private and recorded in a private WeakMap only after its scope becomes prepared. adopt checks ownership, then consumed, aborted and stale states before its not-prepared guard. The only remaining declared status besides prepared is open, which no recorded Candidate can have. No await or external callback occurs between those checks. Only these three unreachable arms and their three statements are exempt. Normal changes, replacement preparation, unchanged candidates, aborted and stale candidates, ownership errors and adoption remain measured. The complete tracker, including every constructor, call site and status assignment, is hash-bound. This argument assumes standard native arrays, Maps, WeakMaps and JavaScript intrinsics.",
		counters: [
			{
				metric: "branches",
				name: "operation preparation receives a settled uncached scope",
				arm: 0,
				start: {
					line: 1122,
					column: 1,
				},
				end: {
					line: 1122,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "operation preparation rejects a settled uncached scope",
				start: {
					line: 1122,
					column: 21,
				},
				end: {
					line: 1122,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "uncached operation preparation is not a replacement",
				arm: 1,
				start: {
					line: 1123,
					column: 1,
				},
				end: {
					line: 1127,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "uncached nonreplacement operation emission",
				start: {
					line: 1127,
					column: 8,
				},
				end: {
					line: 1127,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "an owned candidate has never been prepared",
				arm: 0,
				start: {
					line: 1272,
					column: 2,
				},
				end: {
					line: 1272,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "adoption rejects an owned unprepared candidate",
				start: {
					line: 1272,
					column: 41,
				},
				end: {
					line: 1272,
					column: null,
				},
			},
		],
	},
	{
		id: "constant-watch-report",
		file: "packages/core/src/state/watchable.ts",
		sha256: "d31fe20b988a028c9ecc936385e90b1e42a0028841cb4508485edfebe0e4d0e6",
		dependencies: [
			{
				file: "packages/core/src/watch.ts",
				sha256: "e37f8357cb4209c137e9bb17e636a857a3b1b0116e0999604663ff353c517cc3",
			},
			{
				file: "packages/core/src/state/index.ts",
				sha256: "6bde27b50f6ff78b1c103d7814a6b2cebb3ba7e14f2d14bb193d47379fbefb9c",
			},
			{
				file: "packages/core/package.json",
				sha256: "bfa90b86df5e9cd24089da694567c87702a154b50e9a4ecb5c0613e4f10a3a53",
			},
		],
		reason:
			"The public constant factory returns a Watchable, whose watch operation exposes only a consumer WatchHandle. Constant.openWatch creates a Watch and attaches cancellation, but never stores it in a source or calls its producer operations. It cannot enqueue an update or failure. WatchQueue calls its report callback only after delivering a pending update to a failing listener; a constant watch never has a pending context, so start only drains an empty queue. Stop and abort clear the reporter without calling it. The constant's empty reporter therefore has no supported caller. Only that function counter is exempt; constant values, watch construction, starting, stopping, cancellation and listener errors on real changing sources stay measured. The proof binds the factory, consumer and producer definitions and public re-exports. Acquiring the concrete Watch implementation and manually publishing into a constant's consumer handle is outside the constant-watch protocol, as are replaced prototypes or built-ins.",
		counters: [
			{
				metric: "functions",
				name: "report callback on a constant consumer watch",
				start: {
					line: 159,
					column: 9,
				},
				end: {
					line: 159,
					column: null,
				},
			},
		],
	},
	{
		id: "store-export-native-return",
		file: "packages/core/src/store/export.ts",
		sha256: "24f4fd9f84e0980404e6a8b44ef4fd47542a8dcb5eb454b498bbbd551be96da3",
		dependencies: [
			{
				file: "packages/core/src/store/store.ts",
				sha256: "6dfe8ff57ec5067ce2a33684fdf98ff0d0e2ce0873be19b6ec78338d62c77811",
			},
			{
				file: "packages/core/src/store/host-data.ts",
				sha256: "14a2c96334be96c02e972a959cfbdf34855756df6b83139a208fb4378a38a648",
			},
			{
				file: "packages/core/src/store/index.ts",
				sha256: "29e0aea98f3cbcf751d8ecede2c98cbc61434796b8b67e94f431f98104815da5",
			},
			{
				file: "packages/core/package.json",
				sha256: "bfa90b86df5e9cd24089da694567c87702a154b50e9a4ecb5c0613e4f10a3a53",
			},
		],
		reason:
			"StoreExport is internal. Its two construction sites use the built-in ObjectsStore returned by openStore: store.export and exportHostData. The private iterator is always the native parts async generator. Returning before its first next completes without executing the body. Returning at a yield executes only its finally release. That release is provided by ObjectsStore.take and only deletes a private Set entry and resolves a native promise, so it is idempotent and cannot throw under standard JavaScript intrinsics. A return queued while next is pending is a separate async-generator request: an earlier read or conversion failure rejects next, closes the generator and leaves the queued return successful. A pending read that never settles cannot reject that return either. Thus the return promise's catch callback cannot execute for this implementation. Read failures and cancellation remain measured. The proof binds the generator, release implementation, both construction sites and public export lists. Replacing internal Store methods, a nonconforming object cast to ObjectsStore, or replaced generator intrinsics is outside this argument. A native-generator queue probe verifies the next-failure/return ordering.",
		counters: [
			{
				metric: "functions",
				name: "native export generator return rejection",
				start: {
					line: 74,
					column: 47,
				},
				end: {
					line: 74,
					column: 49,
				},
			},
		],
	},
	{
		id: "document-initial-commit-detach",
		file: "packages/durable/src/session/session.ts",
		sha256: "bc1e5a129df151ce18012b88956a259e985889675d3459a27b35951a113f1877",
		dependencies: [
			{
				file: "packages/durable/src/session/observer.ts",
				sha256: "d89bf4e47fe19be87532aa8d74b853c4c265431f5c80eff3914b57ff797274a6",
			},
			{
				file: "packages/core/src/watch.ts",
				sha256: "e37f8357cb4209c137e9bb17e636a857a3b1b0116e0999604663ff353c517cc3",
			},
			{
				file: "packages/durable/src/runtime.ts",
				sha256: "13b7ca5947fcb995e7f5d9d7a3db824d36979dbf608ef3a55e79559be7d6ff49",
			},
			{
				file: "packages/durable/src/index.ts",
				sha256: "a36ba0bc86ab534c5d2aecea3b5b8c69cc2e1a0c1a3171ac62ba944274c20438",
			},
		],
		reason:
			"The private document attachment has two callers. One constructs a Watch; the other constructs a GuardedObserver. Both constructors only store their inputs and initialize private fields; neither invokes a callback or exposes the new observer. After construction, followCommits synchronously checks Session health, adds a listener to a private Set and returns its remover. No await, user callback or publication occurs before that remover replaces offCommit. An exception from construction or registration exits before detach can be called. Cancellation is attached only after the document attachment returns. The package exposes Session through its factories rather than exporting SessionImpl, and the sole runtime subclass, RuntimeImpl, does not override followCommits. Thus the initial empty offCommit function has no supported caller. Only its function counter is exempt. The separate initial offClose callback is reachable during close registration and remains measured, together with normal detachment, shutdown and cancellation. Replacing instance methods or prototypes to invoke the listener during registration is outside this argument.",
		counters: [
			{
				metric: "functions",
				name: "document commit detacher before synchronous registration",
				start: {
					line: 970,
					column: 24,
				},
				end: {
					line: 970,
					column: null,
				},
			},
		],
	},
	{
		id: "json-parser-native-error",
		file: "packages/ai/src/utils/json-parse.ts",
		sha256: "bf8d1daedf82d9721dab35e4ef262ef64145fc757cae031eb7056a3257fcefab",
		reason:
			"For the supported string input and standard JavaScript intrinsics, the guarded call chain consists of JSON.parse, string operations in repairJson, and an explicit new Error for a non-object result. There is no reviver or user callback. JSON.parse failures are Error instances in the current realm, and the explicit domain error is also an Error. Consequently the non-Error diagnostic arm cannot execute. Invalid JSON, repaired JSON, rejected scalars and their diagnostics remain measured. Replacing built-in parsing functions or supplying non-string objects is outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "native tool argument parsing throws a non-Error value",
				arm: 1,
				start: {
					line: 69,
					column: 22,
				},
				end: {
					line: 69,
					column: 76,
				},
			},
		],
	},
	{
		id: "proxy-url-native-error",
		file: "packages/ai/src/utils/node-http-proxy.ts",
		sha256: "c50a7142795099b4c4a8f3f97883bf678a6e1567139c40f2de99418041a55c73",
		reason:
			"The try block contains only the native URL constructor applied to the selected proxy string. For supported string settings and standard JavaScript intrinsics, a rejected URL throws an Error instance in the current realm. No callback or custom coercion is involved. Only the non-Error diagnostic arm is exempt; invalid proxy strings, target parsing, exclusions and protocol refusals remain measured. A replacement global URL constructor or an object supplied in place of a string is outside this argument.",
		counters: [
			{
				metric: "branches",
				name: "native proxy URL parsing throws a non-Error value",
				arm: 1,
				start: {
					line: 63,
					column: 50,
				},
				end: {
					line: 63,
					column: 104,
				},
			},
		],
	},
	{
		id: "faux-deferred-submission-options",
		file: "packages/ai/src/providers/faux.ts",
		sha256: "0205e620d29081df84e49958dca5c4292a87b47d19c5c34f26f0d540c2d8314c",
		reason:
			"The private deferred Map has one insertion site, inside if(settings?.deferred). Entering that branch requires non-nullish settings, which are stored unchanged in the entry's options field. No code deletes or replaces that field, and the entry and Map are not exposed. A successful Map lookup in fetchDeferred therefore always has options. The empty-object nullish fallback cannot execute. Missing handles, cancellation, pending polls and repeated final fetches remain measured.",
		counters: [
			{
				metric: "branches",
				name: "stored deferred submission has no options",
				arm: 1,
				start: {
					line: 435,
					column: 91,
				},
				end: {
					line: 435,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-primary-write-promotion",
		file: "packages/core/src/json-changes/tracker.ts",
		sha256: "79e0e6100282428162a9dfb97ce90deeec6810d814339a16d2d19dc7c03d8591",
		reason:
			"The private write helper has two callers: the object Proxy setter rejects symbol keys, and appendText converts its key with String before calling. Its key is therefore always a string. Entering the map-promotion else arm requires writes to be absent and the preceding undefined-or-equal primary-key condition to be false. The primary key must already be defined and different. No callback runs between that predicate and the inner check, so the inner undefined arm cannot execute. All writes, deletions and map promotion stay measured.",
		counters: [
			{
				metric: "branches",
				name: "map promotion has no primary write to retain",
				arm: 1,
				start: {
					line: 208,
					column: 2,
				},
				end: {
					line: 208,
					column: null,
				},
			},
		],
	},
	{
		id: "thread-cache-first-key",
		file: "packages/ai/src/api/anthropic/threads.ts",
		sha256: "36833f5ca0adf8acbf51fbe671a0a71a3e40a5347908bbf8efdf48fe67cf8e38",
		reason:
			"The private checkpoint Map is checked for size greater than 10000 immediately before reading its first key. There is no await or user callback between that check and keys().next(). With native Map iteration, a nonempty map cannot report done on its first entry. Only that empty-iterator branch arm is exempt; eviction, thread reuse and cleanup remain measured.",
		counters: [
			{
				metric: "branches",
				name: "nonempty thread cache has no first key",
				arm: 1,
				start: {
					line: 30,
					column: 2,
				},
				end: {
					line: 30,
					column: null,
				},
			},
		],
	},
	{
		id: "socket-terminal-state",
		file: "packages/ai/src/api/openai/codex-websocket.ts",
		sha256: "99b27e1dfe24a936808c3a2fa8bf6e84395af77238a7ef56590264ed04c01dea",
		reason:
			"The private frame iterator exits its loop only after stopped becomes true. The message handler sets stopped together with terminal=true or with an Error in failure. The error and abort handlers set failure, and the close handler supplies failure whenever terminal is false. None clears terminal or failure. After the loop, a failure is thrown before the terminal guard. Thus a normal fallthrough always has terminal=true. A consumer return or throw exits through finally instead of reaching this guard. Only the impossible throw and its branch arm are exempt; protocol errors, cancellation and terminal frames remain measured.",
		counters: [
			{
				metric: "branches",
				name: "frame loop ends without a terminal event or failure",
				arm: 0,
				start: {
					line: 394,
					column: 2,
				},
				end: {
					line: 394,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "throw after a frame loop ends without any cause",
				start: {
					line: 394,
					column: 17,
				},
				end: {
					line: 394,
					column: null,
				},
			},
		],
	},
	{
		id: "codex-account-token-split",
		file: "packages/ai/src/api/openai/codex-protocol.ts",
		sha256: "790aab883f82fb8981b38bc2bbd66a7661aa0108eb972fda6bb228764dbdab03",
		reason:
			"For string tokens and standard JavaScript intrinsics, split('.') returns an array of strings. The function rejects arrays whose length is not three before reading index one. The middle string can be empty but cannot be nullish, so the empty-string nullish fallback cannot execute. Malformed and blank token payloads still execute their parser and rejection paths.",
		counters: [
			{
				metric: "branches",
				name: "account token has no middle split part",
				arm: 1,
				start: {
					line: 148,
					column: 41,
				},
				end: {
					line: 148,
					column: 55,
				},
			},
		],
	},
	{
		id: "codex-credential-token-split",
		file: "packages/ai/src/auth/oauth/openai-codex.ts",
		sha256: "a40e09ab9bb17f6c16011094cb3321feaf4507cb4e9beb6ab663f3193a06d00e",
		reason:
			"For string access tokens and standard JavaScript intrinsics, split('.') produces an array of strings. Credential decoding reads index one only inside the length-equals-three branch. The middle string therefore exists, including when empty, and its nullish fallback cannot execute. Token parsing, rejected credentials and provider response failures remain measured.",
		counters: [
			{
				metric: "branches",
				name: "credential token has no middle split part",
				arm: 1,
				start: {
					line: 46,
					column: 44,
				},
				end: {
					line: 46,
					column: 58,
				},
			},
		],
	},
	{
		id: "refresh-loop-error",
		file: "packages/ai/src/auth/oauth/kimi-coding.ts",
		sha256: "412f285418dacd8422a4d893423e8608851684483885b564e48f90382abba2c7",
		reason:
			"The private refresh loop has exactly four attempts. Every continuation stores an Error in last. The last attempt can leave the loop only through its catch, which also stores an Error; the retry-status continuation explicitly requires an earlier attempt. Every other last-attempt path returns or throws. With standard Error construction, last cannot be nullish at the final throw. Only that fallback arm is exempt; request, retry, cancellation and terminal errors remain measured.",
		counters: [
			{
				metric: "branches",
				name: "exhausted refresh has no recorded error",
				arm: 1,
				start: {
					line: 122,
					column: 7,
				},
				end: {
					line: 122,
					column: null,
				},
			},
		],
	},
	{
		id: "delta-private-dispatch",
		file: "packages/core/src/json-changes/diff.ts",
		sha256: "a9e3bdd32fb5506a8b30ab04529409174e081c2e67cd6267d7f6bcb3f7b0b28d",
		reason:
			"diffRevisions returns a root replacement before entering the operation-cost loop. Recursive edits have nonempty paths, so no later operation can be a root replacement. The cost helper and operation list are private and are not exposed to callers. Its root-replacement case preserves exhaustive handling of the Op union, but no caller can dispatch that case.",
		counters: [
			{
				metric: "statements",
				name: "root replacement operation cost",
				start: {
					line: 381,
					column: 3,
				},
				end: {
					line: 381,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "root replacement cost dispatch",
				arm: 0,
				start: {
					line: 379,
					column: 1,
				},
				end: {
					line: 396,
					column: null,
				},
			},
		],
	},
	{
		id: "import-transaction-adapter",
		file: "packages/core/src/store/import.ts",
		sha256: "6468d3706d91488796aa798f1e346f3640aea9d17d162534e58091385c373e42",
		dependencies: [
			{
				file: "packages/core/src/store/schema.ts",
				sha256: "943e89a2d69a5f625e68ab1158c2ccf7368520f2d8813d81125c19d64ab944f0",
			},
			{
				file: "packages/core/src/sqlite/migrations.ts",
				sha256: "dccc1ac34974394d3f10af80795296f82bc1687cb8f030be9ca26fcd4b881e95",
			},
			{
				file: "packages/core/src/sqlite/index.ts",
				sha256: "e588cd5d70633fcd0eea1e8608a392c5df639daea39b1338d3293ceee4fb683b",
			},
		],
		reason:
			"The private adapter is passed only to applyStoreSchema. That function calls get and applySqliteMigrations. Migrations calls only transaction on this adapter; its callback receives the original executor. No caller can obtain the adapter. Its exec, run, runCounted, all and close methods therefore have no call path.",
		counters: [
			{
				metric: "functions",
				name: "import adapter exec",
				start: {
					line: 43,
					column: 17,
				},
				end: {
					line: 43,
					column: null,
				},
			},
			{
				metric: "functions",
				name: "import adapter run",
				start: {
					line: 44,
					column: 27,
				},
				end: {
					line: 44,
					column: null,
				},
			},
			{
				metric: "functions",
				name: "import adapter runCounted",
				start: {
					line: 45,
					column: 34,
				},
				end: {
					line: 45,
					column: null,
				},
			},
			{
				metric: "functions",
				name: "import adapter all",
				start: {
					line: 47,
					column: 27,
				},
				end: {
					line: 47,
					column: null,
				},
			},
			{
				metric: "functions",
				name: "import adapter close",
				start: {
					line: 49,
					column: 21,
				},
				end: {
					line: 51,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "import adapter exec body",
				start: {
					line: 43,
					column: 17,
				},
				end: {
					line: 43,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "import adapter run body",
				start: {
					line: 44,
					column: 27,
				},
				end: {
					line: 44,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "import adapter runCounted body",
				start: {
					line: 45,
					column: 34,
				},
				end: {
					line: 45,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "import adapter all body",
				start: {
					line: 47,
					column: 27,
				},
				end: {
					line: 47,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "import adapter close error",
				start: {
					line: 50,
					column: 3,
				},
				end: {
					line: 50,
					column: null,
				},
			},
		],
	},
	{
		id: "streaming-json-private-root",
		file: "packages/ai/src/utils/streaming-json.ts",
		sha256: "b70ee0f8960a2ed942c4ea16f23f9bc92fd835585f81e71593442d022861dc29",
		reason:
			"The private level stack starts with a root location. Nested levels are created while a parent exists and therefore have a field, item or absent location. A completed root stops append before another root can begin. Thus the outer level projects to root, a parentless location request can only start an absent root, and the private put helper receives only field or item locations. Its root return is retained for the broad Location type but has no caller. The argument covers malformed text as well as valid JSON; no internal stack or helper is exposed.",
		counters: [
			{
				metric: "branches",
				name: "outer JSON snapshot cannot lose its root",
				arm: 1,
				start: {
					line: 111,
					column: 20,
				},
				end: {
					line: 111,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "completed JSON roots do not request another location",
				arm: 1,
				start: {
					line: 117,
					column: 35,
				},
				end: {
					line: 117,
					column: null,
				},
			},
			{
				metric: "branches",
				name: "private container write does not receive root",
				arm: 0,
				start: {
					line: 266,
					column: 1,
				},
				end: {
					line: 266,
					column: null,
				},
			},
			{
				metric: "statements",
				name: "private container root return",
				start: {
					line: 266,
					column: 31,
				},
				end: {
					line: 266,
					column: null,
				},
			},
		],
	},
	{
		id: "json-control-character",
		file: "packages/ai/src/utils/json-parse.ts",
		sha256: "bf8d1daedf82d9721dab35e4ef262ef64145fc757cae031eb7056a3257fcefab",
		reason:
			"For supported string inputs, the only caller of the private escapeControl helper passes an indexed string code unit from the bounded repairJson loop, after codePointAt(0) has identified a control character between 0 and 31. That nonempty one-unit string cannot produce an undefined code point with standard JavaScript intrinsics. The helper is not exported and has no other caller. Its nullish 0000 fallback therefore cannot execute.",
		counters: [
			{
				metric: "branches",
				name: "control character has no code point",
				arm: 1,
				start: {
					line: 17,
					column: 16,
				},
				end: {
					line: 17,
					column: 76,
				},
			},
		],
	},
	{
		id: "response-id-splits",
		file: "packages/ai/src/api/openai/responses-shared.ts",
		sha256: "12b291ca99af396924cf14005a4c3687e2abf5ce68a798e95bbcfc739f8d6dba",
		dependencies: [
			{
				file: "packages/ai/src/types.ts",
				sha256: "016b834aebfd20bc66176805e1c7fc68a553bf8977e8abaa3dd8767ab7713b52",
			},
		],
		reason:
			"For supported string IDs and standard JavaScript intrinsics, split with the nonempty separator | always returns at least one string, even for an empty ID. The two first-element destructuring defaults and first-element nullish fallback therefore cannot execute. The second-element default is reached only after includes(|) succeeds, which guarantees a second string. The helper source and the string-ID contracts are hash-bound together. Blank strings remain measured; falsy-string fallbacks elsewhere remain measured.",
		counters: [
			{
				metric: "branches",
				name: "normalized call ID has no first split part",
				arm: 0,
				start: {
					line: 179,
					column: 9,
				},
				end: {
					line: 179,
					column: 20,
				},
			},
			{
				metric: "branches",
				name: "delimited ID has no second split part",
				arm: 0,
				start: {
					line: 179,
					column: 20,
				},
				end: {
					line: 179,
					column: 29,
				},
			},
			{
				metric: "branches",
				name: "tool call ID has no first split part",
				arm: 0,
				start: {
					line: 305,
					column: 13,
				},
				end: {
					line: 305,
					column: 27,
				},
			},
			{
				metric: "branches",
				name: "tool result ID has no first split part",
				arm: 1,
				start: {
					line: 345,
					column: 14,
				},
				end: {
					line: 345,
					column: null,
				},
			},
		],
	},
	{
		id: "read-index-distinct-equality-columns",
		file: "packages/core/src/store/read-index.ts",
		dependencies: [
			{
				file: "packages/core/src/store/read-plan.ts",
				sha256: "1a4253cb964c66841392c32aa519b5aac657f40e9261dd8693abd44dbad6783a",
			},
		],
		reason:
			"ReadPlan builds its equality entries from a private native Map keyed by primitive column-name strings. It copies that Map into the readonly equalities array. ReadIndex copies the entries again before native Array.sort. Distinct Map keys cannot compare equal as strings. The comparator therefore returns -1 or 1 for every pair of different entries; only its final zero arm is unreachable. Equal query operands, repeated conditions, both lexical directions, empty equality lists and the bounded tuple fallback remain measured. Complete source hashes bind construction and sorting. This assumes standard native Map and Array.sort behavior and unmodified readonly query-plan metadata; fabricated plans and replaced built-ins are outside the proof.",
		counters: [
			{
				metric: "branches",
				name: "equal names in distinct indexed equality entries",
				arm: 1,
				start: {
					line: 54,
					column: 86,
				},
				end: {
					line: 54,
					column: 100,
				},
			},
		],
		sha256: "8fbace5f357edf4c3c52b4202c14c86a7c95e7c3fc69c1cee0f650d1eb9c366d",
	},
];

export function verifyCoverageProof(proof, sources) {
	for (const expected of [proof, ...(proof.dependencies ?? [])])
		assert.equal(
			createHash("sha256").update(sources[expected.file]).digest("hex"),
			expected.sha256,
			`${proof.id}: source changed; review the proof again`,
		);

	if (proof.id === "shell-native-nonempty-output") {
		const stream = new Readable({ read() {} });
		try {
			for (const empty of [Buffer.alloc(0), new Uint8Array(0), ""]) {
				stream.push(empty);
				assert.equal(stream.read(), null);
			}
			stream.push(Buffer.from("visible"));
			assert.deepEqual(stream.read(), Buffer.from("visible"));
		} finally {
			stream.destroy();
		}
		return;
	}
	if (proof.id === "jsonl-native-utf8-error") {
		for (const bytes of [[0xff], [0xc0, 0xaf], [0xe2, 0x82], [0xed, 0xa0, 0x80]])
			assert.throws(() => new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes)), TypeError);
		return;
	}
	if (["json-parser-native-error", "jsonl-native-parser-error"].includes(proof.id)) {
		for (const input of ["{", "[", "not-json", '"\\uZZZZ"', '"unterminated'])
			assert.throws(
				() => JSON.parse(input),
				(error) => error instanceof Error,
			);
		return;
	}
	if (proof.id === "catalog-generation-timestamp") {
		const manifest = JSON.parse(sources[proof.dependencies[0].file]);
		assert.equal(typeof manifest.generatedAt, "string");
		assert.equal(Number.isFinite(Date.parse(manifest.generatedAt)), true);
		return;
	}
	if (proof.id === "proxy-url-native-error") {
		for (const input of ["http://[invalid", "http:// ", "https://:%", "http://host.invalid:wrong"])
			assert.throws(
				() => new URL(input),
				(error) => error instanceof Error,
			);
		return;
	}
	if (["thread-cache-first-key"].includes(proof.id)) {
		const map = new Map();
		for (const key of ["", "thread", "界", ...Array.from({ length: 10001 }, (_, index) => String(index))])
			map.set(key, true);
		while (map.size) {
			const first = map.keys().next();
			assert.equal(first.done, false);
			assert.equal(typeof first.value, "string");
			map.delete(first.value);
		}
		assert.equal(map.keys().next().done, true);
		return;
	}
	if (proof.id === "codex-account-token-split" || proof.id === "codex-credential-token-split") {
		for (const token of ["", "token", ".", "..", "header..signature", ".payload.", "🙂.界.\n", "a.b.c.d"]) {
			const parts = token.split(".");
			if (parts.length === 3) assert.equal(typeof parts[1], "string");
		}
		return;
	}
	if (proof.id === "response-id-splits") {
		for (const id of ["", "call", "|", "call|", "|item", "a||b", "🙂|界", "a\0|\n"]) {
			const parts = id.split("|");
			assert(parts.length >= 1);
			assert.equal(typeof parts[0], "string");
			if (id.includes("|")) {
				assert(parts.length >= 2);
				assert.equal(typeof parts[1], "string");
			}
		}
		return;
	}
	if (proof.id === "json-control-character") {
		for (let unit = 0; unit < 32; unit++) {
			const char = String.fromCharCode(unit);
			assert.equal(char.length, 1);
			assert.equal(char.codePointAt(0), unit);
		}
		return;
	}

	if (
		[
			"edit-committed-diff-first-change",
			"node-binary-reader-explicit-follow-option",
			"tool-search-ranked-name-presence",
			"partial-arguments-filtered-root-change",
			"conformance-asserted-snapshot-shapes",
			"memory-status-index-membership",
			"jsonl-private-replay-error-objects",
			"writer-private-failure-disjunction",
			"ownership-null-parent-is-conversation",
			"task-graph-validated-conversation-owner",
			"deferred-private-prepared-adoption",
			"inbox-stable-position-selection",
			"deferred-hold-conversation-scope",
			"transcript-private-pending-request-identity",
			"transaction-private-owner-presence",
			"transaction-private-held-eligibility",
			"transaction-private-copy-scope",
			"transaction-private-held-scope",
			"transaction-private-held-publication",
			"nested-tool-settlement-normalized-content",
			"generation-private-planned-models",
			"line-scanner-private-selected-range",
			"runtime-default-client-identity",
			"image-private-header-byte-bounds",
			"sqlite-nonempty-cache-iterator",
			"snapshot-distinct-own-keys",
			"codemode-private-call-rows",
			"table-fingerprint-distinct-keys",
			"indexeddb-initial-upgrade-version",
			"applier-native-table-name-errors",
			"native-flush-handle-kind",
			"watch-relevant-strict-descendants",
			"contract-fingerprint-distinct-members",
			"shell-native-exit-outcome",
			"shell-native-locator-pid",
			"scheduler-private-drain-exit",
			"tool-private-park-cancellation-mark",
			"scheduler-private-sleeping-membership",
			"scheduler-private-current-invocation-end",
			"applier-private-validated-key-columns",
			"applier-native-host-name-errors",
			"read-plan-validated-inner-match",
			"tool-private-running-start-time",
			"transaction-private-document-acquisition",
			"generation-private-nonempty-history",
			"session-private-pin-balance",
			"writer-failure-recorded-before-wrap",
			"watch-private-normalized-options",
			"watch-private-inventory-membership",
			"watch-native-fallback-mode",
			"watch-private-reported-ancestry",
			"validator-resolved-reference-traversal",
			"delta-private-copy-containers",
			"delta-reorder-equal-lengths",
			"delta-semantic-nonempty-regions",
			"delta-identity-nonempty-tail",
			"read-first-line-part",
			"sqlite-initial-schema-version",
			"native-watch-explicit-event-flag",
			"memory-document-ownership",
			"memory-live-document-bases",
			"memory-write-variants",
			"anthropic-private-cache-content",
			"anthropic-result-loop-discriminator",
			"completions-private-cache-content",
			"completions-reasoning-detail-pairs",
			"oauth-native-request-target",
			"repaired-streaming-json-null-result",
			"completions-single-grammar-close",
			"anthropic-strict-error-inheritance",
			"anthropic-final-block-variants",
			"completions-final-block-variants",
			"completions-result-loop-discriminator",
			"retry-error-message-presence",
			"binary-reader-regular-file-kind",
			"kimi-native-json-credential-errors",
			"delta-array-parent-key",
			"delta-raw-array-layout",
			"delta-open-active-contexts",
			"delta-transaction-mode",
			"delta-replacement-current-revision",
			"delta-insertion-plan-spans",
			"delta-unordered-plan-permutation",
			"delta-readded-base-keys",
			"delta-preparation-control-flow",
			"delta-dense-ancestor-paths",
			"constant-watch-report",
			"store-export-native-return",
			"document-initial-commit-detach",
			"refresh-loop-error",
			"import-transaction-adapter",
			"delta-private-dispatch",
			"streaming-json-private-root",
			"socket-terminal-state",
			"delta-primary-write-promotion",
			"faux-deferred-submission-options",
			"shell-private-serialized-write-admission",
			"read-index-distinct-equality-columns",
			"transcript-covered-gap-split-boundary",
		].includes(proof.id)
	)
		return;
	assert.fail(`Unknown coverage proof: ${proof.id}`);
}
