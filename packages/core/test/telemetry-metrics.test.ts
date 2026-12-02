import { InMemoryTelemetryContext, NOOP_TELEMETRY_CONTEXT } from "@ark/telemetry";
import { expect, test, vi } from "vitest";
import { coreMetrics, countingOnly } from "../src/telemetry/instrumentation.ts";

test("Core metrics reuse instruments per backend and preserve counter metadata", () => {
	const recorder = new InMemoryTelemetryContext();
	const create = vi.spyOn(recorder, "counter");
	const metrics = coreMetrics(recorder);
	expect(coreMetrics(recorder)).toBe(metrics);
	const counter = metrics.counter("objects.data.validations");
	expect(metrics.counter("objects.data.validations")).toBe(counter);
	counter.add(2);
	metrics.counter("objects.store.commits").add(1);
	expect(create).toHaveBeenCalledTimes(2);
	expect(recorder.getMetrics()).toMatchObject([
		{ kind: "counter", name: "objects.data.validations", description: "Validated values.", value: 2 },
		{ kind: "counter", name: "objects.store.commits", value: 1 },
	]);
	const another = new InMemoryTelemetryContext();
	expect(coreMetrics(another)).not.toBe(metrics);
	expect(coreMetrics(another).counter("objects.store.commits")).not.toBe(metrics.counter("objects.store.commits"));
	expect(coreMetrics(undefined)).toBe(coreMetrics(undefined));
	expect(() => coreMetrics(undefined).counter("objects.data.walks").add(1)).not.toThrow();
});

test("counting-only contexts record metrics without starting spans", async () => {
	const recorder = new InMemoryTelemetryContext();
	const span = countingOnly(recorder);
	expect(span.startSpan).toBe(NOOP_TELEMETRY_CONTEXT.startSpan);
	expect(span.metrics).toBe(recorder);
	await span.startSpan({ name: "read" }, (child) => child.metrics?.counter("rows").add(3));
	expect(recorder.getSpans()).toEqual([]);
	expect(recorder.getMetrics()).toEqual([]);
	span.metrics?.counter("rows").add(3);
	expect(recorder.getMetrics()).toMatchObject([{ name: "rows", value: 3 }]);
});
