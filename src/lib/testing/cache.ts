/**
 * The Workers Cache API (`caches.default`), kept in memory. Test-only: nothing
 * in the app imports it. Keeps whatever it is given for as long as the test
 * runs; how old a copy is is the reader's to judge.
 */
export function fakeCache() {
	const stored = new Map<string, Response>();
	const key = (request: RequestInfo | URL) =>
		typeof request === 'string' || request instanceof URL ? String(request) : request.url;

	const cache = {
		async match(request: RequestInfo | URL) {
			return stored.get(key(request))?.clone();
		},
		async put(request: RequestInfo | URL, response: Response) {
			stored.set(key(request), response.clone());
		},
		async delete(request: RequestInfo | URL) {
			return stored.delete(key(request));
		}
	};

	return {
		/** Pass as the cache to read through. */
		cache: cache as unknown as Cache,
		/** The addresses held now. */
		keys: () => [...stored.keys()],
		/** Forget everything. */
		clear: () => stored.clear()
	};
}
