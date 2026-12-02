import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { conversationNode, OwnershipTree, type StoredTask } from "../src/tasks/ownership.ts";
import { idFromNumber } from "../src/identifiers.ts";
import { MemoryStorage } from "../src/storage/memory.ts";
import type { ConversationId, TaskId } from "../src/types.ts";
import { commitWrites } from "../src/conformance/commit-writes.ts";

const conversation = (value: number) => idFromNumber<ConversationId>(value);
const taskId = (value: number) => idFromNumber<TaskId<null>>(value);
function tree() {
	return new OwnershipTree(new MemoryStorage(), context, {
		read() {},
		onEnd() {},
		released() {},
		resolved() {},
	});
}
function task(id: number, scope: number, owner?: number): StoredTask {
	return {
		id: taskId(id),
		conversationId: conversation(scope),
		kind: "scope",
		version: 1,
		input: null,
		background: false,
		abortRequested: false,
		...(owner === undefined ? {} : { owner: taskId(owner) }),
		state: { status: "pending", checkpoint: { phase: "run" } },
	};
}

test("an absent task produces one unknown ancestor and then ends the traversal", () => {
	const ownership = tree();
	expect([...ownership.ancestors(taskId(404))]).toEqual([{ kind: "unknown" }]);
	expect(ownership.nearest(task(405, 1, 404))).toBeUndefined();
	expect(ownership.inScope(taskId(404), conversation(1))).toBeUndefined();
});

test("loading an ancestor first wakes an already tracked child with unresolved ownership", async () => {
	const storage = new MemoryStorage(),
		parent = task(10, 1),
		child = task(20, 1, 10),
		ends: (() => void)[] = [];
	let resolved = 0;
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: conversation(1) } },
			{ type: "task", value: parent },
			{ type: "task", value: child },
		],
		context,
	);
	const ownership = new OwnershipTree(storage, context, {
		read() {},
		onEnd: (end) => ends.push(end),
		released() {},
		resolved() {
			resolved++;
		},
	});
	try {
		ownership.track(child);
		expect(ownership.known(child.id)).toBe(false);
		await ownership.load(parent.id);
		expect(resolved).toBe(1);
		expect(ownership.known(child.id)).toBe(false);
		await ownership.load(child.id);
		expect(ownership.known(child.id)).toBe(true);
		expect(ownership.owned(parent.id)).toEqual([child.id]);
		expect([...ownership.ancestors(child.id)].map((node) => node.kind)).toEqual(["task", "task", "conversation"]);
	} finally {
		for (const end of ends) end();
		ownership.prune();
		await storage.close(context);
	}
});

test("loading a stored task restores its owner chain without making either task live", async () => {
	const storage = new MemoryStorage(),
		parent = task(10, 1),
		child = task(20, 1, 10),
		releases: (() => void)[] = [];
	await commitWrites(
		storage,
		[
			{ type: "conversation", value: { id: conversation(1) } },
			{ type: "task", value: parent },
			{ type: "task", value: child },
		],
		context,
	);
	const ownership = new OwnershipTree(storage, context, {
		read() {},
		onEnd: (end) => releases.push(end),
		released() {},
		resolved() {},
	});
	try {
		await ownership.load(child.id);
		expect(ownership.known(child.id)).toBe(true);
		expect([...ownership.ancestors(child.id)]).toEqual([
			{
				kind: "task",
				id: child.id,
				node: { conversationId: conversation(1), background: false, owner: parent.id },
			},
			{ kind: "task", id: parent.id, node: { conversationId: conversation(1), background: false } },
			{ kind: "conversation", id: conversation(1) },
		]);
		expect(ownership.live.size).toBe(0);
		ownership.track(child);
		expect(ownership.direct(parent.id)).toEqual([child]);
	} finally {
		for (const release of releases) release();
		ownership.prune();
		await storage.close(context);
	}
});

test("two staged children reuse an ended ancestor's path without duplicating its edge", () => {
	const ownership = tree(),
		parent = task(10, 1),
		left = task(20, 1, 10),
		right = task(21, 1, 10);
	ownership.conversation(conversation(1), null);
	ownership.track({
		...parent,
		memos: undefined,
		state: { status: "terminal", outcome: { status: "completed", result: null } },
	});
	const overlay = {
		tasks: new Map([
			[left.id, left],
			[right.id, right],
		]),
		conversations: new Map<ConversationId, TaskId | null>(),
	};
	const descendants = [...ownership.descendants(conversationNode(conversation(1)), { overlay })];
	expect(descendants.map((node) => node.id)).toEqual([parent.id, left.id, right.id]);
	expect(ownership.owned(parent.id, overlay)).toEqual([left.id, right.id]);
	expect(ownership.owned(parent.id)).toEqual([]);
});

test("a descendant traversal skips a staged task removed between yielded siblings", () => {
	const ownership = tree(),
		parent = task(10, 1),
		left = task(20, 1, 10),
		right = task(21, 1, 10);
	ownership.conversation(conversation(1), null);
	ownership.track(parent);
	const overlay = {
		tasks: new Map([
			[left.id, left],
			[right.id, right],
		]),
		conversations: new Map<ConversationId, TaskId | null>(),
	};
	const traversal = ownership.descendants(parent.id, { overlay });
	expect(traversal.next().value).toMatchObject({ id: left.id, node: left });
	overlay.tasks.delete(right.id);
	expect([...traversal]).toEqual([]);
	expect(ownership.owned(parent.id, overlay)).toEqual([left.id]);
});

test("an unloaded conversation terminates ancestry as unknown until its ownership is known", () => {
	const ownership = tree(),
		id = conversation(2),
		node = conversationNode(id);
	expect([...ownership.ancestors(node)]).toEqual([{ kind: "conversation", id }, { kind: "unknown" }]);
	ownership.conversation(id, null);
	expect([...ownership.ancestors(node)]).toEqual([{ kind: "conversation", id }]);
});

test("staged child tasks form one foreground subtree under a live owner before commit", () => {
	const ownership = tree();
	ownership.conversation(conversation(1), null);
	ownership.track(task(10, 1));
	const child = task(20, 1, 10),
		grandchild = task(21, 1, 20);
	const overlay = {
		tasks: new Map([
			[child.id, child],
			[grandchild.id, grandchild],
		]),
		conversations: new Map<ConversationId, TaskId | null>(),
	};
	expect(ownership.owned(taskId(10), overlay)).toEqual([taskId(20), taskId(21)]);
	expect(ownership.owned(taskId(10))).toEqual([]);
	expect(ownership.known(taskId(20))).toBe(false);
});

test("staged work reconnects a retained ended owner and its conversation to the root", () => {
	const ownership = tree();
	ownership.conversation(conversation(1), null);
	ownership.track({
		...task(10, 1),
		memos: undefined,
		state: { status: "terminal", outcome: { status: "completed", result: null } },
	});
	ownership.conversation(conversation(2), taskId(10));
	const staged = task(20, 2);
	const overlay = { tasks: new Map([[staged.id, staged]]), conversations: new Map<ConversationId, TaskId | null>() };
	expect([...ownership.descendants(conversationNode(conversation(1)))]).toEqual([]);
	const first = [...ownership.descendants(conversationNode(conversation(1)), { overlay })];
	expect(first.map(({ id, live }) => [id, live?.id])).toEqual([
		[taskId(10), undefined],
		[taskId(20), taskId(20)],
	]);
	expect(ownership.owned(taskId(10), overlay)).toEqual([taskId(20)]);
	expect([...ownership.descendants(conversationNode(conversation(1)), { overlay })]).toEqual(first);
	expect([...ownership.descendants(conversationNode(conversation(1)))]).toEqual([]);
});

test("affected conversations include owned conversations' ancestors across task chains", () => {
	const ownership = tree();
	ownership.conversation(conversation(1), null);
	ownership.track(task(10, 1));
	ownership.track(task(11, 1, 10));
	ownership.conversation(conversation(2), taskId(11));
	ownership.track(task(12, 2));
	ownership.conversation(conversation(3), taskId(12));
	const scopes = new Set<ConversationId>();
	expect(ownership.addConversationAncestors(conversation(3), scopes)).toBe(true);
	expect([...scopes]).toEqual([conversation(3), conversation(2), conversation(1)]);
});

test("unknown conversation ownership or an unloaded owning task requests a complete check", () => {
	const ownership = tree();
	const scopes = new Set<ConversationId>();
	expect(ownership.addConversationAncestors(conversation(1), scopes)).toBe(false);
	ownership.conversation(conversation(2), taskId(10));
	expect(ownership.addConversationAncestors(conversation(2), new Set())).toBe(false);
});

test("a deep task chain still affects only its containing conversation", () => {
	const ownership = tree();
	ownership.conversation(conversation(1), null);
	for (let id = 10; id < 10_010; id++) ownership.track(task(id, 1, id === 10 ? undefined : id - 1));
	const scopes = new Set<ConversationId>();
	expect(ownership.addConversationAncestors(conversation(1), scopes)).toBe(true);
	expect([...scopes]).toEqual([conversation(1)]);
});

test("unloaded ownership stays unknown and keeps foreground idle checks conservative", async () => {
	const ownership = tree(),
		pending = task(20, 2, 10);
	ownership.track(pending);
	expect(ownership.inScope(taskId(20), conversation(1))).toBeUndefined();
	expect(ownership.nearest(pending)).toBeUndefined();
	expect(ownership.idle(conversation(1))).toBe(false);
	expect(ownership.idle(undefined)).toBe(false);
	expect(ownership.idle(conversation(1), () => false)).toBe(true);
	await ownership.load(taskId(999));
	expect(ownership.known(taskId(999))).toBe(false);
});

test("ended background owners shield the root while their conversation can still count foreground work", () => {
	const ownership = tree(),
		background = { ...task(10, 1), background: true };
	ownership.conversation(conversation(1), null);
	ownership.track({
		...background,
		memos: undefined,
		state: { status: "terminal", outcome: { status: "completed", result: null } },
	});
	ownership.conversation(conversation(2), taskId(10));
	ownership.track(task(11, 2));
	ownership.track(task(12, 2, 11));
	expect(ownership.inScope(conversationNode(conversation(2)), conversation(1))).toBe(false);
	expect(ownership.inScope(conversationNode(conversation(2)), conversation(1), true)).toBe(true);
	expect(ownership.nearest(task(11, 2))).toBeUndefined();
	expect(ownership.idle(conversation(1))).toBe(true);
	expect(ownership.idle(conversation(2))).toBe(false);
	expect(ownership.owned(taskId(10))).toEqual([taskId(11), taskId(12)]);
	expect(ownership.owned(taskId(10), undefined, false, new Set([taskId(11)]))).toEqual([taskId(11)]);
	expect(ownership.direct(taskId(10))).toEqual([]);
	expect(ownership.direct(taskId(11)).map((record) => record.id)).toEqual([taskId(12)]);
});
