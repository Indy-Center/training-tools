/**
 * Identity, faked over `fetch`: the one stand-in every test uses. Test-only:
 * nothing in the app imports it. The people are made up.
 */
import type { Session } from '$lib/user';

export const IDENTITY_URL = 'https://id.flyindycenter.com';

/** The Worker's vars and secret for reaching identity. */
export const IDENTITY_ENV = {
	PUBLIC_IDENTITY_URL: IDENTITY_URL,
	IDENTITY_CLIENT_ID: 'training-tools',
	IDENTITY_API_CLIENT_ID: 'training-api',
	IDENTITY_API_CLIENT_SECRET: 'made-up-secret'
} as const;

/** A member as identity's `/oauth/userinfo` describes them. */
export const CLAIMS = {
	sub: '1000002',
	name: 'Jo Rivera',
	given_name: 'Joanna',
	family_name: 'Rivera',
	preferred_name: 'Jo Rivera',
	pronouns: null,
	rating: 'S2',
	pilot_rating: 'PPL',
	division: 'USA',
	region: 'AMAS',
	subdivision: 'ZID',
	roles: ['training:admin'],
	operating_initials: 'JR',
	teamspeak_uid: null,
	active: true,
	email: 'jo@example.com',
	active_session: null,
	active_flight_plan: null
};

/** A signed-in member's session, as `handle` puts it on `locals`. */
export function testSession(
	user: Partial<Session['user']> & { cid: string },
	roles: string[] = []
): Session {
	return {
		user: {
			name: null,
			rating: null,
			division: null,
			email: null,
			operatingInitials: null,
			discordId: null,
			...user
		},
		roles
	};
}

/** A JSON body to answer with, a status to fail with, or no answer at all. */
export type Reply = Record<string, unknown> | number | 'down';

function answer(reply: Reply): Response {
	if (reply === 'down') throw new TypeError('fetch failed');
	if (typeof reply === 'number') return Response.json({ error: 'failed' }, { status: reply });
	return Response.json(reply);
}

/**
 * `users` for `fakeIdentity()`, from each member's operating initials: null for
 * a member with none. A CID left out has never signed in.
 */
export function usersWithInitials(initials: Record<string, string | null>): Record<string, Reply> {
	return Object.fromEntries(
		Object.entries(initials).map(([cid, pair]) => [
			cid,
			{ sub: cid, preferred_name: null, operating_initials: pair }
		])
	);
}

export type IdentityRequest = {
	url: string;
	method: string;
	authorization: string | null;
	body: string;
};

/**
 * The endpoints this app calls itself; the browser goes to the others. `users`
 * is by CID, and a CID it doesn't hold is a 404. Records every request.
 */
export function fakeIdentity(
	opts: { userinfo?: Reply; token?: Reply; users?: Record<string, Reply> } = {}
) {
	const requests: IdentityRequest[] = [];
	const usersUrl = `${IDENTITY_URL}/api/users/`;

	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		requests.push({
			url,
			method: init?.method ?? 'GET',
			authorization: new Headers(init?.headers).get('Authorization'),
			body: String(init?.body ?? '')
		});
		if (url === `${IDENTITY_URL}/oauth/userinfo`) return answer(opts.userinfo ?? CLAIMS);
		if (url === `${IDENTITY_URL}/oauth/token`) {
			return answer(
				opts.token ?? { access_token: 'new-token', token_type: 'Bearer', expires_in: 3600 }
			);
		}
		if (url.startsWith(usersUrl)) return answer(opts.users?.[url.slice(usersUrl.length)] ?? 404);
		throw new Error(`unexpected request to ${url}`);
	}) as typeof globalThis.fetch;

	return { fetch, requests };
}

/**
 * A `fetch` for a test that fakes another service over `fetch` too (Jira,
 * VATUSA, the CMS): identity's URLs go to a `fakeIdentity()`, by host, and
 * every other request to `other`. `requests` holds identity's only.
 */
export function identityBeside(
	other: (input: RequestInfo | URL, init?: RequestInit) => unknown,
	opts: Parameters<typeof fakeIdentity>[0] = {}
) {
	const identity = fakeIdentity(opts);
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
		String(input).startsWith(`${IDENTITY_URL}/`)
			? identity.fetch(input, init)
			: other(input, init)) as typeof globalThis.fetch;
	return { fetch, requests: identity.requests };
}

/** The cookies a browser sent, recording what the response sets and deletes. */
export function cookieJar(sent: Record<string, string> = {}) {
	const jar = new Map(Object.entries(sent));
	const set: { name: string; value: string; options: Record<string, unknown> }[] = [];
	const deleted: { name: string; path: unknown }[] = [];
	return {
		set,
		deleted,
		/** The toasts an action raised, as `<Toaster>` reads them from its cookie. */
		toasts(): { level?: string; message?: string; [key: string]: unknown }[] {
			const last = set.filter((cookie) => cookie.name === 'centerline-toasts').at(-1);
			return last ? JSON.parse(last.value) : [];
		},
		cookies: {
			get: (name: string) => jar.get(name),
			set(name: string, value: string, options: Record<string, unknown>) {
				jar.set(name, value);
				set.push({ name, value, options });
			},
			delete(name: string, options: Record<string, unknown>) {
				jar.delete(name);
				deleted.push({ name, path: options.path });
			}
		}
	};
}
