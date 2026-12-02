import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { defineConfig } from "vitest/config";
import manifest from "./package.json" with { type: "json" };
import { typescriptSources } from "./scripts/coverage-provider.mjs";
import { workspaceSource } from "./scripts/coverage-instrument.ts";

const temporary = realpathSync(tmpdir());

export default defineConfig({
	esbuild: false,
	oxc: false,
	plugins: [
		typescriptSources,
		{
			name: "workspace-test-sources",
			enforce: "pre",
			resolveId: workspaceSource,
		},
	],
	test: {
		globalSetup: ["packages/environments/test/build-daemon.ts"],
		env: { TMPDIR: temporary },
		include: [...manifest.workspaces.map((directory) => `${directory}/test/**/*.test.ts`), "test/*.test.ts"],
		coverage: {
			provider: "custom",
			customProviderModule: "./scripts/coverage-provider.mjs",
			include: manifest.workspaces.map((directory) => `${directory}/src/**/*.ts`),
			exclude: ["**/*.d.ts"],
			reporter: ["text", "json", "json-summary", "html"],
			reportsDirectory: "coverage",
			thresholds: {
				lines: 90,
				branches: 78,
				functions: 88,
				statements: 87,
				"packages/codemode/src/**": { 100: true },
				"packages/environments/src/**": { 100: true },
				"packages/telemetry/src/**": { 100: true },
				"packages/durable/src/conformance/**": { functions: 100 },
				"packages/durable/src/agents/generation-task.ts": { functions: 100 },
				"packages/core/src/data/validator.ts": { functions: 100 },
				"packages/ai/src/auth/context.ts": { 100: true },
				"packages/ai/src/api/shared/lazy.ts": { 100: true },
				"packages/ai/src/api/anthropic/client.ts": { 100: true },
				"packages/ai/src/api/google/request.ts": { 100: true },
				"packages/ai/src/api/google/vertex.ts": { 100: true },
				"packages/ai/src/api/bedrock/client.ts": { 100: true },
				"packages/ai/src/utils/provider-retry.ts": { 100: true },
				"packages/ai/src/utils/abort-signals.ts": { 100: true },
				"packages/ai/src/providers/cloudflare-stream.ts": { 100: true },
				"packages/ai/src/api/anthropic/threads.ts": { lines: 100, functions: 100, statements: 100 },
				"packages/ai/src/api/google/shared.ts": { lines: 100, functions: 100, statements: 100 },
				"packages/durable/src/runtime.ts": { lines: 100, functions: 100, statements: 100 },
				"packages/durable/src/extensions/definitions.ts": { 100: true },
				"packages/durable/src/conversations/entries.ts": { 100: true },
				"packages/durable/src/errors.ts": { 100: true },
				"packages/durable/src/tools/env.ts": { 100: true },
				"packages/durable/src/images/exif.ts": { 100: true },
				"packages/durable/src/session/mutation-queue.ts": { 100: true },
				"packages/durable/src/session/keys.ts": { 100: true },
				"packages/durable/src/storage/store/storage.ts": { 100: true },
			},
		},
	},
});
