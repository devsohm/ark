import { createModels } from "@ark/ai";
import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { Type } from "typebox";
import { expect, test } from "vitest";
import { createRegistry, defineSignal, Runtime, MemoryStorage, type SignalResult, type TaskId } from "../src/index.ts";

test.each(["closed", "read-only", "closed read-only"] as const)(
	"signal delivery on a %s runtime returns a rejected promise",
	async (state) => {
		const storage = new MemoryStorage();
		const id = await storage.mintId<TaskId>();
		const token = defineSignal({ name: "lifecycle-reply", version: 1, schema: Type.String() });
		const runtime = await Runtime.open(
			storage,
			{ models: createModels(), registry: createRegistry(), readOnly: state !== "closed" },
			context,
		);
		if (state !== "read-only") await runtime.close(context);
		try {
			let pending: Promise<SignalResult> | undefined;
			expect(() => {
				pending = runtime.signal(id, token, "reply", "answer", context);
			}).not.toThrow();
			expect(pending).toBeInstanceOf(Promise);
			await expect(pending).rejects.toThrow(state === "closed" ? /closed/ : /Read-only Runtime/);
			if (state === "read-only") expect((await runtime.inspect(context)).scheduling).toBe("paused");
		} finally {
			await runtime.close(context);
		}
	},
);

test("signal delivery uses internal admission when public convenience methods are replaced", async () => {
	const storage = new MemoryStorage();
	const id = await storage.mintId<TaskId>();
	const token = defineSignal({ name: "unregistered-reply", version: 1, schema: Type.String() });
	const runtime = await Runtime.open(storage, { models: createModels(), registry: createRegistry() }, context);
	runtime.resume = () => {
		throw new Error("Public resume override must not run");
	};
	runtime.commit = async () => {
		throw new Error("Public commit override must not run");
	};
	try {
		await expect(runtime.signal(id, token, "reply", "answer", context)).resolves.toBe("not_found");
		expect((await runtime.inspect(context)).scheduling).toBe("running");
	} finally {
		await runtime.close(context);
	}
});
