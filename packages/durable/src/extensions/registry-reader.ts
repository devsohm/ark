import type { Context } from "@ark/core/context";
import type { NativeObserver, NativeObservation } from "@ark/core/observation";
import type { RegistryReader, RegistrySnapshot, ToolRegistration } from "../runtime-types.ts";

export interface RegistrySource<T> {
	readonly value: T;
	observe(observer: NativeObserver<T>, context: Context): NativeObservation<T>;
}

export function registryReader<T extends ToolRegistration = ToolRegistration>(
	value: RegistrySource<RegistrySnapshot<T>>,
	context: Context,
): RegistryReader<T> {
	return {
		snapshot() {
			return value.value;
		},
		subscribe(listener) {
			const observation = value.observe(
				{
					advance(call) {
						if (call.kind === "value") listener();
					},
					end() {},
				},
				context,
			);
			return () => observation.detach();
		},
	};
}
