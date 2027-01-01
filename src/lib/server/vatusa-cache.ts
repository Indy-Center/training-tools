/**
 * Reads of VATUSA kept for a short while, so a page load doesn't ask VATUSA
 * each time. Every read that goes through here is shared by every viewer:
 *
 * - a copy younger than 15 minutes is given without asking VATUSA;
 * - within a Worker instance, at most one request per address is in flight:
 *   a read that finds one waits for its answer;
 * - when VATUSA refuses (or doesn't answer) and an older copy is kept, the
 *   copy is given instead of the refusal.
 *
 * The copies live in the Workers Cache API (`caches.default`), under a
 * made-up `https://vatusa-cache.invalid` address; nothing is stored in D1.
 * Each request to VATUSA is logged by its path, never with its body or key.
 */

/** How long a copy is given without asking VATUSA. */
const FRESH_MS = 15 * 60_000;

/** How long a copy is kept for when VATUSA refuses: a day. */
const KEPT_SECONDS = 24 * 60 * 60;

const CACHE_ORIGIN = 'https://vatusa-cache.invalid';

/** Reads in flight in this Worker instance, by path. */
const inFlight = new Map<string, Promise<unknown>>();

type Stored<T> = { storedAt: string; value: T };

export type CacheOptions = {
	/** The cache to keep copies in: `caches.default` when left out; null for none. */
	cache?: Cache | null;
	now: Date;
};

/**
 * `read()`'s answer for VATUSA's `path` (e.g. `/v2/user/1/training/records`,
 * no key), through the cache. Throws what `read()` throws when VATUSA refuses
 * and no copy is kept. `read()` must give something JSON can hold.
 */
export function readThroughCache<T>(
	path: string,
	read: () => Promise<T>,
	options: CacheOptions
): Promise<T> {
	const pending = inFlight.get(path);
	if (pending) return pending as Promise<T>;

	const reading = readOnce(path, read, options).finally(() => inFlight.delete(path));
	inFlight.set(path, reading);
	return reading;
}

async function readOnce<T>(
	path: string,
	read: () => Promise<T>,
	{ cache = defaultCache(), now }: CacheOptions
): Promise<T> {
	const key = `${CACHE_ORIGIN}${path}`;
	const kept = cache ? await match<T>(cache, key) : null;
	if (kept && now.getTime() - Date.parse(kept.storedAt) < FRESH_MS) return kept.value;

	console.info(`VATUSA: GET ${path}`);
	let value: T;
	try {
		value = await read();
	} catch (error) {
		if (kept) return kept.value;
		throw error;
	}

	if (cache) {
		const stored: Stored<T> = { storedAt: now.toISOString(), value };
		try {
			await cache.put(
				key,
				Response.json(stored, { headers: { 'Cache-Control': `max-age=${KEPT_SECONDS}` } })
			);
		} catch (error) {
			console.error('VATUSA cache: could not keep a copy', error);
		}
	}
	return value;
}

async function match<T>(cache: Cache, key: string): Promise<Stored<T> | null> {
	try {
		const response = await cache.match(key);
		if (!response) return null;
		const stored = (await response.json()) as Stored<T>;
		return typeof stored?.storedAt === 'string' ? stored : null;
	} catch (error) {
		console.error('VATUSA cache: could not read a copy', error);
		return null;
	}
}

/** The Worker's cache; none where there is no Cache API (Node, tests). */
function defaultCache(): Cache | null {
	return (globalThis as { caches?: { default?: Cache } }).caches?.default ?? null;
}
