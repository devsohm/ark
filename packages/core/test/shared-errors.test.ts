import { expect, test } from "vitest";
import {
	ObjectsError,
	PluginError,
	OBJECTS_ERROR_REASONS,
	asObjectsError,
	forbidden,
	invalid,
	isObjectsError,
	objectsErrorFromJson,
} from "../src/data/errors.ts";
import { broken, openFailure, sameCause, waitingFor } from "../src/data/failure.ts";

test("typed errors preserve their envelope, category and cause across JSON", () => {
	for (const [code, reasons] of Object.entries(OBJECTS_ERROR_REASONS)) {
		for (const reason of code === "invalid" ? reasons : [undefined, ...reasons]) {
			const envelope = { code, ...(reason === undefined ? {} : { reason }), message: "failure", details: { n: 1 } };
			const error = objectsErrorFromJson(envelope);
			expect(error.toJSON()).toEqual(envelope);
			expect(isObjectsError(error)).toBe(true);
			expect(isObjectsError(error, "invalid")).toBe(code === "invalid");
			expect(asObjectsError(error, "outer")).toBe(error);
		}
	}
	expect(isObjectsError(new Error("ordinary"))).toBe(false);
	expect(isObjectsError(null)).toBe(false);
	expect(invalid("args", "no").toJSON()).toEqual({ code: "invalid", reason: "args", message: "no" });
	expect(invalid("args", "no", { count: 1 }).details).toEqual({ count: 1 });
	expect(forbidden("denied").toJSON()).toEqual({ code: "forbidden", message: "denied" });
	expect(forbidden("denied", [1]).details).toEqual([1]);
	const source = new Error("cause"),
		converted = asObjectsError(source, "read");
	expect(converted.message).toBe("read: cause");
	expect(converted.cause).toBe(source);
	expect(asObjectsError(5, "read").message).toBe("read: 5");
	expect(new PluginError("bad", "message").details).toBeUndefined();
	expect(new PluginError("bad", "message", true)).toMatchObject({ name: "PluginError", code: "bad", details: true });
});

test.each([
	null,
	[],
	0,
	"error",
	{},
	{ code: "bad", message: "x" },
	{ code: 2, message: "x" },
	{ code: "gone", message: 1 },
	{ code: "gone", message: "x", extra: true },
	{ code: "invalid", message: "x" },
	{ code: "gone", reason: "args", message: "x" },
])("error parsing refuses an invalid envelope %#", (raw) => {
	expect(() => objectsErrorFromJson(raw)).toThrow("Invalid ObjectsError JSON");
});

test("failure categories and waiting diagnostics retain the underlying problem", () => {
	const err = new ObjectsError({ code: "unavailable", message: "root", details: { x: 1 } });
	expect(openFailure(err, "open")).toEqual({ kind: "transient", error: err });
	expect(openFailure(broken(err), "open")).toEqual({ kind: "broken", error: err });
	expect(openFailure(broken("bad"), "open").error.message).toBe("open: bad");
	const waiting = waitingFor("a", waitingFor("b", err).error);
	expect(waiting.error.message).toBe("waiting for a: root");
	expect(waiting.error.cause).toBeInstanceOf(ObjectsError);
	expect(
		waitingFor("a", new ObjectsError({ code: "unavailable", message: "waiting for unfinished" })).error.message,
	).toContain("waiting for unfinished");
	for (const error of [
		new ObjectsError({ code: "contract_mismatch", message: "v" }),
		new ObjectsError({ code: "unavailable", reason: "version", message: "v" }),
	])
		expect(waitingFor("a", error).error.reason).toBe("version");
	for (const [blocker, message] of [
		["x".repeat(600), "short"],
		["short", "x".repeat(600)],
		["x".repeat(300), "y".repeat(600)],
	])
		expect(waitingFor(blocker, new ObjectsError({ code: "gone", message })).error.message.length).toBeLessThanOrEqual(
			500,
		);
	const first = { kind: "transient", error: err } as const;
	expect(sameCause(first, first)).toBe(true);
	expect(sameCause(first, { kind: "transient", error: objectsErrorFromJson(err.toJSON()) })).toBe(true);
	expect(sameCause(first, { kind: "broken", error: err })).toBe(false);
	for (const fields of [
		{ code: "gone", message: "root", details: { x: 1 } },
		{ code: "unavailable", reason: "busy", message: "root", details: { x: 1 } },
		{ code: "unavailable", message: "other", details: { x: 1 } },
		{ code: "unavailable", message: "root", details: { x: 2 } },
	])
		expect(sameCause(first, { kind: "transient", error: objectsErrorFromJson(fields) })).toBe(false);
});
