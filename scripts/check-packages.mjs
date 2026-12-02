import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const allowed = new Map([
	["@ark/telemetry", []],
	["@ark/core", ["@ark/telemetry"]],
	["@ark/ai", ["@ark/telemetry"]],
	["@ark/codemode", []],
	["@ark/durable", ["@ark/core", "@ark/ai", "@ark/codemode", "@ark/telemetry"]],
	["@ark/environments", ["@ark/core", "@ark/durable"]],
]);
const packages = new Map(
	manifest.workspaces.map((directory) => {
		const value = JSON.parse(readFileSync(path.join(root, directory, "package.json"), "utf8"));
		return [value.name, { directory, value }];
	}),
);
const failures = [];
for (const name of allowed.keys()) if (!packages.has(name)) failures.push(`Missing workspace: ${name}`);
for (const entry of readdirSync(path.join(root, "packages"), { withFileTypes: true }))
	if (entry.isDirectory() && !manifest.workspaces.includes(`packages/${entry.name}`))
		failures.push(`Undeclared package directory: ${entry.name}`);
for (const [name, { directory, value }] of packages) {
	const dependencies = allowed.get(name);
	if (!dependencies) {
		failures.push(`Unknown workspace: ${name}`);
		continue;
	}
	for (const field of ["dependencies", "peerDependencies", "optionalDependencies"])
		for (const [dependency, version] of Object.entries(value[field] ?? {})) {
			if (!dependency.startsWith("@ark/")) continue;
			if (!dependencies.includes(dependency)) failures.push(`${name}: forbidden ${field} entry ${dependency}`);
			else if (version !== packages.get(dependency)?.value.version)
				failures.push(`${name}: workspace dependency version differs for ${dependency}`);
		}
	function sourceFiles(folder) {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const file = path.join(folder, entry.name);
			if (entry.isDirectory()) sourceFiles(file);
			else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
				const source = readFileSync(file, "utf8");
				const imports = source.matchAll(/(?:from\s*|import\s*\(?\s*|require\(\s*)["'](@ark\/[^"']+)["']/g);
				for (const [, specifier] of imports) {
					const dependency = specifier.split("/").slice(0, 2).join("/");
					if (dependency !== name && !dependencies.includes(dependency))
						failures.push(`${path.relative(root, file)}: forbidden source dependency ${dependency}`);
					else if (
						dependency !== name &&
						![value.dependencies, value.peerDependencies, value.optionalDependencies].some(
							(field) => field?.[dependency],
						)
					)
						failures.push(`${path.relative(root, file)}: undeclared source dependency ${dependency}`);
				}
			}
		}
	}
	sourceFiles(path.join(root, directory, "src"));
}
if (failures.length) throw new Error(failures.join("\n"));
console.log("Package dependency boundaries passed.");
