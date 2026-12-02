import type { Id, Seq } from "./types.ts";

export function idFromNumber<RecordId extends Id<string>>(value: number): RecordId {
	return value as RecordId;
}
export function seqFromNumber(value: number): Seq {
	return value as Seq;
}

export type IndexedIdentity = "Task kind" | "Document kind" | "Document key" | "Request ID";
export function identityProblem(label: IndexedIdentity, value: string): string | undefined {
	if ((label === "Document key" || label === "Request ID") && value.length === 0) return `${label} must not be empty`;
	if (value.includes("\0") || !value.isWellFormed())
		return `${label} ${JSON.stringify(value)} contains a lone surrogate or NUL`;
	return undefined;
}
export function checkIdentity(label: IndexedIdentity, value: string): void {
	const problem = identityProblem(label, value);
	if (problem !== undefined) throw new TypeError(problem);
}
