import { expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import type { NativeObserver } from "@ark/core/observation";
import { createModels } from "@ark/ai/models";
import {
	createRegistry,
	defineExtension,
	defineTask,
	MemoryStorage,
	Runtime,
	registryReader,
	type RegistrySnapshot,
	type RegistrySource,
} from "../src/index.ts";

it("reads and observes a structural source without a watch method", () => {
	const registry = createRegistry();
	let observer: NativeObserver<RegistrySnapshot> | undefined;
	const source: RegistrySource<RegistrySnapshot> = {
		get value() {
			return registry.snapshot();
		},
		observe(target, receivedContext) {
			expect(receivedContext).toBe(context);
			observer = target;
			return {
				value: registry.snapshot(),
				detach() {
					observer = undefined;
				},
			};
		},
	};
	const reader = registryReader(source, context),
		seen: string[][] = [];
	const detach = reader.subscribe(() =>
		seen.push(
			reader
				.snapshot()
				.installed()
				.map((extension) => extension.name),
		),
	);
	registry.install(defineExtension({ name: "first" }));
	observer!.advance({ kind: "value", value: registry.snapshot() }, context);
	expect(seen).toEqual([["first"]]);
	observer!.advance({ kind: "failed", error: new Error("composition failed") }, context);
	expect(seen).toEqual([["first"]]);
	expect(reader.snapshot()).toBe(registry.snapshot());
	observer!.end({ kind: "ended" });
	expect(seen).toEqual([["first"]]);
	detach();
	expect(observer).toBeUndefined();
});

it("a structural registry update wakes a task waiting for its definition", async () => {
	const registry = createRegistry();
	let observer: NativeObserver<RegistrySnapshot> | undefined;
	const source: RegistrySource<RegistrySnapshot> = {
		get value() {
			return registry.snapshot();
		},
		observe(target) {
			observer = target;
			return {
				value: registry.snapshot(),
				detach() {
					observer = undefined;
				},
			};
		},
	};
	const Work = defineTask<null, { phase: "run" }, null>({
		name: "registry-work",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			async run(_task, runtime, call) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), call);
			},
		},
		async abort() {},
	});
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{ models: createModels(), registry: registryReader(source, context) },
		context,
	);
	try {
		const root = await runtime.root(context);
		const id = await root.commit((tx) => tx.createTask(Work, null, { ownership: { kind: "conversation" } }), context);
		runtime.resume();
		await new Promise<void>((resolve) => setImmediate(resolve));
		registry.install(defineExtension({ name: "registry-work", tasks: [Work] }));
		observer!.advance({ kind: "value", value: registry.snapshot() }, context);
		expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: null });
	} finally {
		await runtime.close(context);
	}
	expect(observer).toBeUndefined();
});
