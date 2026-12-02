import { arr, bool, nul, num, obj, str, union } from "./schema.ts";

export type MessageParam = string | number | boolean | null;
export type MessageData<N extends string = string, K extends string = string> = {
	readonly namespace: N;
	readonly key: K;
	readonly params: MessageParam[];
};
export const MessageSchema = obj({ namespace: str(), key: str(), params: arr(union([str(), num(), bool(), nul()])) });

export function isMessageData(value: unknown): value is MessageData {
	if (!value || typeof value !== "object" || Array.isArray(value) || ArrayBuffer.isView(value)) return false;
	if (Object.keys(value).length !== 3) return false;
	const fields = Object.getOwnPropertyDescriptors(value);
	for (const name of ["namespace", "key", "params"])
		if (!fields[name]?.enumerable || !("value" in fields[name]!)) return false;
	if (typeof fields.namespace!.value !== "string" || typeof fields.key!.value !== "string") return false;
	const params: unknown = fields.params!.value;
	if (!Array.isArray(params)) return false;
	for (let index = 0; index < params.length; index++) {
		if (!Object.hasOwn(params, index)) return false;
		const param: unknown = params[index];
		if (param !== null && typeof param !== "string" && typeof param !== "boolean" && !Number.isFinite(param))
			return false;
	}
	return true;
}
