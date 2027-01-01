/**
 * Putting several fakes behind one `fetch`. Test-only: nothing in the app
 * imports it.
 */

/** A fake that answers `fetch` for one origin, e.g. `https://jira.test`. */
export type FakeService = {
	origin: string;
	fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

/**
 * One `fetch` for every fake given, chosen by origin. A request to an origin
 * none of them serves throws, so a test can't reach the network by mistake.
 * Put identity beside it with `identityBeside(routeFetch(...), { users })`.
 */
export function routeFetch(...services: FakeService[]) {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const service = services.find(({ origin }) => url.startsWith(`${origin}/`));
		if (!service) throw new Error(`unexpected request to ${url}`);
		return service.fetch(input, init);
	}) as typeof globalThis.fetch;
}

/**
 * How a fake fails a call: a status (with a body saying so), no answer at all
 * (`'down'`, as `fetch` throws when the network fails), or an answer that never
 * comes (`'hang'`) until the request's `signal` aborts it.
 */
export type Failure = number | 'down' | 'hang';

/** `fetch`'s side of a `Failure`; `body` goes with a status. */
export function failWith(failure: Failure, body: unknown, init?: RequestInit): Promise<Response> {
	if (failure === 'down') return Promise.reject(new TypeError('fetch failed'));
	if (failure === 'hang') {
		return new Promise((_, reject) => {
			const signal = init?.signal;
			signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
		});
	}
	return Promise.resolve(Response.json(body, { status: failure }));
}
