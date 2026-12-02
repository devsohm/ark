import type { ExecutionEnv } from "../environments/index.ts";
import type { ToolExecutionApi } from "../runtime-types.ts";

export function requireEnv(api: ToolExecutionApi): ExecutionEnv {
	if (api.env === undefined) throw new Error("No execution environment is configured");
	return api.env;
}
