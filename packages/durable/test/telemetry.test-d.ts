import type { TelemetryContext, TelemetryMetrics, TelemetryPropagation } from "@ark/telemetry";
import type { RuntimeOptions } from "../src/index.ts";

declare const basic: TelemetryContext;
declare const complete: TelemetryContext & TelemetryMetrics & TelemetryPropagation;
export const accepted = [{}, { telemetry: basic }, { telemetry: complete }] satisfies readonly Pick<
	RuntimeOptions,
	"telemetry"
>[];
// @ts-expect-error Metrics alone do not provide a span-starting context.
export const invalid: Pick<RuntimeOptions, "telemetry"> = { telemetry: { counter: complete.counter } };
