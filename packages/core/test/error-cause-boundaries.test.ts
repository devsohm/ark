import { expect, test } from "vitest";
import { broken, forbidden, ObjectsError } from "../src/data/index.ts";
import { openFailure, waitingFor } from "../src/data/internal.ts";

test.each(["configuration missing", 37, null, Symbol("missing")])(
	"a thrown primitive %s retains its cause when classified as a broken or transient activation",
	(cause) => {
		const permanent = openFailure(broken(cause), "settings");
		expect(permanent.kind).toBe("broken");
		expect(permanent.error).toMatchObject({ code: "unavailable", message: `settings: ${String(cause)}` });
		expect(permanent.error.cause).toBe(cause);
		const transient = openFailure(cause, "settings");
		expect(transient.kind).toBe("transient");
		expect(transient.error.cause).toBe(cause);
		expect(transient.error.message).toBe(permanent.error.message);
	},
);

test("forbidden errors preserve supplied public details and leave omitted details absent", () => {
	expect(forbidden("No access").toJSON()).toEqual({ code: "forbidden", message: "No access" });
	expect(forbidden("No access", { policy: "project", remaining: 0 }).toJSON()).toEqual({
		code: "forbidden",
		message: "No access",
		details: { policy: "project", remaining: 0 },
	});
});

test.each([
	new ObjectsError({ code: "contract_mismatch", message: "Expected version two" }),
	new ObjectsError({ code: "unavailable", reason: "version", message: "Expected version two" }),
])("waiting preserves a version refusal and its original cause: %s", (cause) => {
	const result = waitingFor("catalog", cause);
	expect(result.kind).toBe("waiting");
	expect(result.error.toJSON()).toEqual({
		code: "unavailable",
		reason: "version",
		message: "waiting for catalog: Expected version two",
	});
	expect(result.error.cause).toBe(cause);
});

test("an oversized blocker is shortened while its short root failure remains intact", () => {
	const cause = new ObjectsError({ code: "gone", message: "Missing" });
	const result = waitingFor("x".repeat(600), cause);
	expect(result.error.message).toBe(`waiting for ${"x".repeat(478)}…: Missing`);
	expect(result.error.cause).toBe(cause);
});
