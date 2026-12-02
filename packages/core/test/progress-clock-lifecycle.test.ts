import { expect, test } from "vitest";
import { Progress, type ProgressClock } from "../src/output.ts";

test.each(["close", "change"] as const)("a reentrant clock can %s progress without an extra write", async (mode) => {
	let onNow = (): void => {};
	const clock: ProgressClock = {
		now() {
			const callback = onNow;
			onNow = () => {};
			callback();
			return 0;
		},
		setTimer(callback) {
			let cancelled = false;
			queueMicrotask(() => {
				if (!cancelled) callback();
			});
			return () => {
				cancelled = true;
			};
		},
	};
	let writes = 0;
	const errors: unknown[] = [];
	const progress = new Progress(
		async () => {
			writes++;
			return 0;
		},
		(error) => errors.push(error),
		0,
		clock,
	);
	let stopping: ReturnType<Progress["stop"]> | undefined;
	try {
		onNow = () => {
			if (mode === "close") stopping = progress.stop();
			else progress.mark();
		};
		const waiting = progress.markAndWait();
		if (mode === "close") {
			if (!stopping) throw new Error("The clock did not request shutdown");
			const pending = await stopping;
			expect(pending).toHaveLength(1);
			expect(writes).toBe(0);
			pending[0]!.resolve();
		}
		await waiting;
		expect(writes).toBe(mode === "close" ? 0 : 1);
		expect(errors).toEqual([]);
		expect(await progress.stop()).toEqual([]);
	} finally {
		await progress.stop();
	}
});
