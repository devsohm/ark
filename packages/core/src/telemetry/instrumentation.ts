import {
	createTypedMetrics,
	defineTelemetrySchema,
	NOOP_TELEMETRY_CONTEXT,
	NOOP_TELEMETRY_METRICS,
	type TelemetryMetrics,
	type TelemetrySpan,
	type TypedTelemetryMetrics,
} from "@ark/telemetry";

const counter = (description: string) => ({ kind: "counter", description, attributes: {} }) as const;
export const CORE_TELEMETRY_SCHEMA = defineTelemetrySchema({
	version: 1,
	spans: {},
	metrics: {
		"objects.data.compilations": counter("Compiled validators."),
		"objects.data.validations": counter("Validated values."),
		"objects.data.walks": counter("Full-value traversals."),
		"objects.store.commits": counter("Storage commits."),
		"objects.store.statements": counter("Committed SQL statements."),
		"objects.query.runs": counter("Live query executions."),
		"objects.query.probes": counter("Keyed checks before repeating a query."),
		"objects.query.skips": counter("Read refreshes avoided after proving their result unchanged."),
		"objects.query.rows": counter("Rows returned by live reads, including the extra boundary row."),
		"objects.derive.computes": counter("Derived-value computations."),
		"objects.derive.diffs": counter("Derived-value comparisons."),
	},
});
export type CoreMetrics = Pick<TypedTelemetryMetrics<readonly [typeof CORE_TELEMETRY_SCHEMA]>, "counter">;
const instruments = new WeakMap<TelemetryMetrics, CoreMetrics>();
export function coreMetrics(source: TelemetryMetrics | undefined): CoreMetrics {
	const metrics = source ?? NOOP_TELEMETRY_METRICS;
	let cached = instruments.get(metrics);
	if (!cached) {
		const typed = createTypedMetrics(metrics, [CORE_TELEMETRY_SCHEMA]);
		const cache = new Map<string, ReturnType<typeof typed.counter>>();
		cached = {
			counter(name) {
				let value = cache.get(name);
				if (!value) {
					value = typed.counter(name);
					cache.set(name, value);
				}
				return value;
			},
		};
		instruments.set(metrics, cached);
	}
	return cached;
}
export function countingOnly(metrics: TelemetryMetrics): TelemetrySpan {
	return { ...NOOP_TELEMETRY_CONTEXT, metrics };
}
