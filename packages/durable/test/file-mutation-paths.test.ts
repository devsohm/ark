import { BACKGROUND_CONTEXT as context } from "@ark/core/context";
import { expect, test } from "vitest";
import { FileError, err, ok, type Result } from "../src/environments/index.ts";
import { NodeExecutionEnv } from "../src/environments/node.ts";
import { withFileMutationQueue } from "../src/tools/file-mutation-queue.ts";

test.each(["/unresolved", "/different-parent"])(
	"an unavailable canonical parent %s leaves the path usable by the mutation queue",
	async (parent) => {
		class Unresolved extends NodeExecutionEnv {
			override async absolutePath(path: string): Promise<Result<string, FileError>> {
				return ok(path);
			}
			override async canonicalPath(path: string): Promise<Result<string, FileError>> {
				return err(new FileError("not_found", "No canonical path", path));
			}
			override async joinPath(): Promise<Result<string, FileError>> {
				return ok(parent);
			}
		}
		const env = new Unresolved({ cwd: "/" });
		const first = withFileMutationQueue(env, "/unresolved", async () => 7, context);
		const second = withFileMutationQueue(env, "/unresolved", async () => 8, context);
		expect(await first).toBe(7);
		expect(await second).toBe(8);
	},
);

test("a missing root child and its canonical address share one mutation queue", async () => {
	class RootAlias extends NodeExecutionEnv {
		override async absolutePath(path: string): Promise<Result<string, FileError>> {
			return ok(path);
		}
		override async joinPath(parts: readonly string[]): Promise<Result<string, FileError>> {
			return ok(posix.resolve(...parts));
		}
		override async canonicalPath(path: string): Promise<Result<string, FileError>> {
			return path === "/new"
				? err(new FileError("not_found", "Not created", path))
				: ok(path === "/" ? "/canonical" : path);
		}
	}
	const env = new RootAlias({ cwd: "/" }),
		entered = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>(),
		events: string[] = [];
	const first = withFileMutationQueue(
		env,
		"/new",
		async () => {
			events.push("first");
			entered.resolve();
			await release.promise;
			return 7;
		},
		context,
	);
	await entered.promise;
	const second = withFileMutationQueue(
		env,
		"/canonical/new",
		async () => {
			events.push("second");
			return 8;
		},
		context,
	);
	try {
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(events).toEqual(["first"]);
		release.resolve();
		expect(await Promise.all([first, second])).toEqual([7, 8]);
		expect(events).toEqual(["first", "second"]);
	} finally {
		release.resolve();
		await Promise.all([first, second]);
	}
});
import { posix } from "node:path";
