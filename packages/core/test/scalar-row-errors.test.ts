import { expect, test } from "vitest";
import { obj } from "@ark/core/contracts/schema";
import { int } from "@ark/core/contracts/schema";
import { RowCodec, checkScalar } from "../src/store/rows.ts";
import { JsonColumn } from "../src/store/json-column.ts";

test("scalar validation reports absent scalar input as a typed argument error", () => {
	for (const type of ["str", "int", "num", "bool"] as const)
		expect(() => checkScalar(type, undefined, "input")).toThrow(
			expect.objectContaining({ code: "invalid", reason: "args", message: `input: undefined is not a ${type} value` }),
		);
});

test("a low-level row codec refuses a JSON cell as a scalar lookup key", () => {
	const json = new JsonColumn(obj({ n: int() }), 1, undefined);
	const rows = new RowCodec([{ name: "id", type: "json", optional: false, json }], ["id"], "raw-key");
	expect(() => rows.key({ id: { n: 1 } }, "get")).toThrow(
		expect.objectContaining({
			code: "invalid",
			reason: "args",
			message: expect.stringContaining("has no scalar value"),
		}),
	);
});
