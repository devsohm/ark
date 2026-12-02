import { createModels, fauxProvider } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { createRegistry, defineTask, Runtime, MemoryStorage, UserEntry, type SetTimer } from "../src/index.ts";
import { SCHEDULER_IDLE_STATE } from "../src/runtime.ts";

test.each(["expire", "close", "decline"] as const)(
	"retained task contexts handle their background timer: %s",
	async (action) => {
		let clock = 1000;
		const timers: { at: number; active: boolean; background: boolean; fire(): void }[] = [];
		const setTimer: SetTimer = (callback, delay, options) => {
			if (action === "decline" && options.background) return;
			const timer = {
				at: clock + delay,
				background: options.background,
				active: true,
				fire() {
					if (!timer.active) throw new Error("Cancelled timer was fired");
					timer.active = false;
					callback();
				},
			};
			timers.push(timer);
			return () => {
				timer.active = false;
			};
		};
		const task = defineTask<null, { phase: "read" }, string>({
			name: "retained-reader",
			version: 1,
			initial: () => ({ phase: "read" }),
			phases: {
				async read(record, runtime, ctx) {
					const view = await runtime.context(record.conversationId, ctx);
					const text = view.messages
						.flatMap((message) => {
							if (message.role !== "user") return [];
							return typeof message.content === "string"
								? [message.content]
								: message.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
						})
						.join("|");
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: text } }), ctx);
				},
			},
			async abort() {},
		});
		const models = createModels(),
			provider = fauxProvider(),
			registry = createRegistry();
		models.setProvider(provider.provider);
		registry.install({ name: "retained-reader", tasks: [task] });
		const runtime = await Runtime.open(
			new MemoryStorage(),
			{ registry, models, now: () => clock, setTimer, settings: { contextRetentionMs: 1000, documentRetentionMs: 0 } },
			context,
		);
		try {
			const conversation = await runtime.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			const append = (text: string) =>
				runtime.commit(
					(tx) =>
						tx.appendEntry(UserEntry, conversation.id, { model: [{ role: "user", content: text, timestamp: clock }] }),
					context,
				);
			const read = async () => {
				const id = await conversation.commit(
					(tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }),
					context,
				);
				runtime.resume();
				return (await runtime.waitForTask(id, context)).state.outcome;
			};
			await append("first");
			expect(await read()).toEqual({ status: "completed", result: "first" });
			await runtime.inspect(context);
			expect(Reflect.get(runtime, SCHEDULER_IDLE_STATE)).toMatchObject({
				contexts: 1,
				idleContexts: 1,
				idleMismatches: 0,
			});
			const expiry = timers.filter((timer) => timer.active && timer.background && timer.at === 2000);
			if (action === "close") {
				expect(expiry).toHaveLength(1);
				await runtime.close(context);
				expect(timers.filter((timer) => timer.active)).toEqual([]);
				return;
			}
			clock = 2000;
			if (action === "expire") {
				expect(expiry).toHaveLength(1);
				expiry[0]!.fire();
				expect(Reflect.get(runtime, SCHEDULER_IDLE_STATE)).toMatchObject({
					contexts: 0,
					idleContexts: 0,
					idleMismatches: 0,
				});
			} else expect(expiry).toEqual([]);
			await append("second");
			await runtime.inspect(context);
			expect(Reflect.get(runtime, SCHEDULER_IDLE_STATE)).toMatchObject({
				contexts: 0,
				idleContexts: 0,
				idleMismatches: 0,
			});
			expect(await read()).toEqual({ status: "completed", result: "first|second" });
			expect(provider.state.callCount).toBe(0);
		} finally {
			await runtime.close(context);
		}
	},
);
