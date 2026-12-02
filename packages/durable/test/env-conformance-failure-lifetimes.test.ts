import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import type { ExecutionEnv, FileChange } from "../src/environments/index.ts";
import { createEnvConformance, createExpectAssertions } from "../src/conformance/index.ts";

class WatchEnv extends NodeExecutionEnv {
	stops = 0;
	notifications = 0;
	readonly overflow: boolean;
	notify: ((change: FileChange) => void) | undefined;
	constructor(cwd: string, overflow: boolean) {
		super({ cwd });
		this.overflow = overflow;
	}
	override async watch(...[_targets, notify]: Parameters<NodeExecutionEnv["watch"]>) {
		this.notify = notify;
		return {
			ok: true as const,
			value: {
				mode: "polling" as const,
				stop: async () => {
					this.stops++;
					this.notify = undefined;
				},
			},
		};
	}
	override async writeFile(...args: Parameters<NodeExecutionEnv["writeFile"]>) {
		const result = await super.writeFile(...args);
		if (result.ok && this.overflow && this.notify) {
			this.notifications++;
			this.notify({ kind: "overflow" });
		}
		return result;
	}
}

test.each([false, true])("environment conformance releases a watcher after delivery, overflow=%s", async (overflow) => {
	const directory = await mkdtemp(join(tmpdir(), "ark-watch-check-")),
		env = new WatchEnv(directory, overflow);
	try {
		const selected = createEnvConformance({
			assertions: createExpectAssertions(expect),
			withEnv: (use) => use(env),
			symlinks: false,
		}).find((check) => check.name === "watch reports a missing target whose ancestors are created");
		if (!selected) throw new Error("Missing watched ancestor case");
		if (overflow) await selected.run();
		else await expect(selected.run()).rejects.toThrow(/No change reported.*AGENTS\.md/);
		expect(env.stops).toBe(1);
		expect(env.notifications).toBe(overflow ? 1 : 0);
		expect(await env.readTextFile("a/b/c/AGENTS.md", context)).toEqual({ ok: true, value: "x" });
	} finally {
		await env.cleanup(context);
		await rm(directory, { recursive: true, force: true });
	}
});

test("enabling listing checks on an environment without listing reports the missing capability", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ark-list-check-")),
		env = new NodeExecutionEnv({ cwd: directory });
	const withoutListing: ExecutionEnv = new Proxy(env, {
		get(target, name) {
			if (name === "listFiles") return undefined;
			const value: unknown = Reflect.get(target, name);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	try {
		const selected = createEnvConformance({
			assertions: createExpectAssertions(expect),
			withEnv: (use) => use(withoutListing),
			listFiles: true,
			symlinks: false,
		}).find((check) => check.name === "listFiles lists files and directories depth first in name order");
		if (!selected) throw new Error("Missing optional listing case");
		await expect(selected.run()).rejects.toThrow("The environment does not implement listFiles");
		expect(await env.exists("a/b/c.txt", context)).toEqual({ ok: true, value: true });
	} finally {
		await env.cleanup(context);
		await rm(directory, { recursive: true, force: true });
	}
});
