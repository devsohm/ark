// A linked signal keeps its first cancelling source so equal error values cannot confuse ownership.
const cancelledBy = new WeakMap<AbortSignal, AbortSignal>();

export function forwardAbort(target: AbortController, source: AbortSignal): void {
	cancelledBy.set(target.signal, source);
	target.abort(source.reason);
}

export function cancellationSource(signal: AbortSignal): AbortSignal {
	let source = cancelledBy.get(signal);
	while (source) {
		signal = source;
		source = cancelledBy.get(signal);
	}
	return signal;
}
