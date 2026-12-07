/**
 * The event a route's `load` or form action is called with, and what it
 * answers by throwing. Test-only: nothing in the app imports it.
 */
import type { Session } from '$lib/user';
import type { Database } from '$lib/server/db';
import { CMS_ENV } from './cms';
import { IDENTITY_ENV } from './identity';
import { JIRA_ENV } from './jira';

/** The Worker's settings for identity, the CMS and Jira, with no secrets or bindings beyond them. */
export const TEST_ENV = { ...IDENTITY_ENV, ...CMS_ENV, ...JIRA_ENV } as unknown as Partial<Env>;

/** What a test says about the request; the rest is filled in. */
export type EventParts = {
	db: Database;
	/** Who is signed in (`testSession(...)`); nobody when left out. */
	session?: Session | null;
	/** `platform.env`. `TEST_ENV` when left out. */
	env?: unknown;
	params?: Record<string, string>;
	/** The page's address. `https://training.test/` when left out. */
	url?: string | URL;
	/** A `cookieJar().cookies`. */
	cookies?: unknown;
	/** `platform.ctx`, for a route that calls `waitUntil`. */
	ctx?: unknown;
};

function parts({ db, session = null, env = TEST_ENV, params = {}, url, cookies, ctx }: EventParts) {
	return {
		locals: { db, session },
		platform: { env, ...(ctx ? { ctx } : {}) },
		params,
		url: new URL(url ?? 'https://training.test/'),
		...(cookies ? { cookies } : {})
	};
}

/**
 * A page load's event. The type comes from where it is passed:
 * `load(loadEvent({ db, session }))`.
 */
export function loadEvent<E>(given: EventParts): E {
	const event = parts(given);
	return { ...event, request: new Request(event.url) } as E;
}

/**
 * A form POST's event, with these fields as its body:
 * `actions.place(formEvent({ id: 'req-1' }, { db, session }))`.
 */
export function formEvent<E>(fields: Record<string, string> | FormData, given: EventParts): E {
	const event = parts(given);
	let body = fields;
	if (!(body instanceof FormData)) {
		body = new FormData();
		for (const [name, value] of Object.entries(fields)) body.set(name, value);
	}
	return { ...event, request: new Request(event.url, { method: 'POST', body }) } as E;
}

/** What a load or action threw: SvelteKit's redirect (`location`) or error. Fails if it didn't. */
export async function thrownBy(promise: Promise<unknown> | (() => unknown)) {
	try {
		await (typeof promise === 'function' ? promise() : promise);
	} catch (thrown) {
		return thrown as { status: number; location?: string; body?: { message: string } };
	}
	throw new Error('expected a redirect or an error to be thrown');
}

/**
 * An action's answer, flat: a `fail(status, data)` as `{ status, ...data }`,
 * what it threw as thrown, and anything else as returned.
 */
export async function answerOf(call: () => unknown) {
	try {
		const result = (await call()) as { status?: number; data?: unknown };
		return result?.status !== undefined && result.data
			? { status: result.status, ...(result.data as object) }
			: result;
	} catch (thrown) {
		return thrown as { status: number; location?: string };
	}
}
