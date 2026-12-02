import { expect, it } from "vitest";
import { identity, identityOf } from "../src/store/read.ts";

it("uses the same SQLite integer key for number and bigint driver results", () => {
	expect(identity(["id"], { id: 7n })).toBe(identity(["id"], { id: 7 }));
	expect(identity(["group", "id"], { group: "a", id: 7n })).toBe(identityOf(["a", 7]));
	expect(identityOf([7n, null, "a"])).toBe(identityOf([7, null, "a"]));
	expect(identityOf([7n])).toBe(7);
	expect(identityOf(["7"])).not.toBe(identityOf([7]));
	expect(identityOf([1, 2])).not.toBe(identityOf([2, 1]));
});
