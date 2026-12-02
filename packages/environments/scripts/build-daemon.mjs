import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
const triple = process.env.CARGO_BUILD_TARGET;
const targets = {
	"aarch64-linux-android": ["android", "arm64"],
	"x86_64-linux-android": ["android", "x64"],
	"aarch64-unknown-linux-gnu": ["linux", "arm64"],
	"x86_64-unknown-linux-gnu": ["linux", "x64"],
	"aarch64-apple-darwin": ["darwin", "arm64"],
	"x86_64-apple-darwin": ["darwin", "x64"],
	"aarch64-pc-windows-msvc": ["windows", "arm64"],
	"x86_64-pc-windows-msvc": ["windows", "x64"],
};
if (triple && !Object.hasOwn(targets, triple)) throw new Error(`Unsupported daemon target: ${triple}`);
const [platform, arch] = triple
	? targets[triple]
	: [process.platform === "win32" ? "windows" : process.platform, process.arch];
if (!["linux", "android", "darwin", "windows"].includes(platform) || !["x64", "arm64"].includes(arch))
	throw new Error(`Unsupported daemon platform: ${process.platform}-${process.arch}`);
const target = resolve(root, process.env.CARGO_TARGET_DIR ?? "daemon/target");
const build = spawnSync(
	"cargo",
	["build", "--release", "--locked", "--manifest-path", resolve(root, "daemon/Cargo.toml"), "--target-dir", target],
	{ cwd: root, stdio: "inherit" },
);
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
const filename = platform === "windows" ? "ark-env.exe" : "ark-env";
const destination = resolve(root, "bin", `ark-env-${platform}-${arch}`);
mkdirSync(destination, { recursive: true });
const executable = resolve(destination, filename);
const temporary = resolve(destination, `${filename}.${randomUUID()}.tmp`);
try {
	copyFileSync(resolve(target, triple ?? "", "release", filename), temporary);
	// Publish the complete file without writing into a daemon that may still be running.
	renameSync(temporary, executable);
} finally {
	rmSync(temporary, { force: true });
}
console.log(executable);
