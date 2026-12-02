type Cache = {
	readonly entries: Map<string, WeakRef<ReadonlySet<string>>>;
	readonly cleanup: FinalizationRegistry<string>;
};
const caches = new WeakMap<object, Cache>();

export function internGrants(owner: object, names: readonly string[]): ReadonlySet<string> {
	let cache = caches.get(owner);
	if (!cache) {
		const entries = new Map<string, WeakRef<ReadonlySet<string>>>();
		// The version owns this registry. Keeping a granted set must not keep its old cache alive.
		const cleanup = new FinalizationRegistry<string>((key) => {
			if (entries.get(key)?.deref() === undefined) entries.delete(key);
		});
		caches.set(owner, (cache = { entries, cleanup }));
	}
	const key = JSON.stringify(names),
		previous = cache.entries.get(key)?.deref();
	if (previous) return previous;
	const value = new Set(names);
	cache.entries.set(key, new WeakRef(value));
	cache.cleanup.register(value, key);
	return value;
}
