import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineDoc, defineDocFamily, defineTask, Runtime, MemoryStorage } from "../src/index.ts";

test.each(["singleton", "family"] as const)(
	"%s document definitions require positive safe integer versions",
	(kind) => {
		const create = (version: number) => {
			const definition = {
				kind: "validated-version",
				version,
				scope: "session" as const,
				initial: () => ({ count: 0 }),
				checkpointWhen: () => false,
			};
			return kind === "singleton"
				? defineDoc(definition)
				: defineDocFamily({ ...definition, family: true, initial: (seed: number) => ({ count: seed }) });
		};
		for (const version of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])
			expect(() => create(version)).toThrow(TypeError);
		expect(create(1).definition.version).toBe(1);
		expect(create(Number.MAX_SAFE_INTEGER).definition.version).toBe(Number.MAX_SAFE_INTEGER);
	},
);

test("a throwing foreground timer falls back to native scheduling and reports once across successive sleeps", async () => {
	const failure = new Error("Configured timer unavailable");
	const reports: unknown[] = [];
	let attempts = 0;
	const task = defineTask<null, { phase: "wait" } | { phase: "done" }, number>({
		name: "timer-fallback",
		version: 1,
		initial: () => ({ phase: "wait" }),
		phases: {
			async wait(_record, runtime, ctx) {
				await runtime.sleepUntil(Date.now() + 10, { phase: "done" }, ctx);
			},
			async done(_record, runtime, ctx) {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: 42 } }), ctx);
			},
		},
		async abort() {},
	});
	const registry = createRegistry();
	registry.install({ name: "timer-fallback", tasks: [task] });
	const runtime = await Runtime.open(
		new MemoryStorage(),
		{
			registry,
			models: createModels(),
			onReport: (report) => reports.push(report.error),
			setTimer(_callback, _delay, options) {
				if (options.background) return;
				attempts++;
				throw failure;
			},
		},
		context,
	);
	try {
		const root = await runtime.root(context);
		runtime.resume();
		for (let index = 0; index < 2; index++) {
			const id = await root.commit((tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
			expect((await runtime.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: 42 });
		}
		expect(attempts).toBeGreaterThanOrEqual(2);
		expect(reports).toEqual([failure]);
	} finally {
		await runtime.close(context);
	}
});
