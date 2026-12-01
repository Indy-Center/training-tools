import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDENTITY_ENV, cookieJar, fakeIdentity } from '$lib/testing/identity';
import { GET as logout } from '../logout/+server';
import { GET as login } from './+server';
import { GET as callback } from './callback/+server';

/** Signing in and out through identity's OAuth flow, with identity faked over `fetch`. */

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const TRAINING = 'https://training.flyindycenter.com';
const PAGE = `${TRAINING}/certifications?q=jo`;
const EXPIRED = 'This sign-in has expired. Open the training site again to sign in.';

function request(
	href: string,
	cookies: Record<string, string> = {},
	answers: Parameters<typeof fakeIdentity>[0] = {}
) {
	const identity = fakeIdentity(answers);
	vi.stubGlobal('fetch', identity.fetch);
	const jar = cookieJar(cookies);
	const event = {
		url: new URL(href, TRAINING),
		cookies: jar.cookies,
		locals: { session: null },
		platform: { env: IDENTITY_ENV }
	};
	return { event, identity, jar };
}

/** What a route throws: a redirect or an error. Either may be thrown or rejected. */
async function thrownBy(route: (event: never) => unknown, event: unknown): Promise<any> {
	try {
		await route(event as never);
	} catch (thrown) {
		return thrown;
	}
	throw new Error('did not throw');
}

async function redirectOf(route: (event: never) => unknown, event: unknown): Promise<string> {
	const thrown = await thrownBy(route, event);
	expect(thrown).toMatchObject({ status: 302 });
	return thrown.location;
}

/** The cookies a sign-in to `returnUrl` leaves in the browser, and the state identity echoes back. */
async function begun(returnUrl = PAGE) {
	const { event, jar } = request(`/login?return_url=${encodeURIComponent(returnUrl)}`);
	const authorize = new URL(await redirectOf(login, event));
	const cookies = Object.fromEntries(jar.set.map(({ name, value }) => [name, value]));
	return { cookies, state: authorize.searchParams.get('state')! };
}

describe('/login', () => {
	it('sends the browser to authorize with a state it keeps in a short-lived cookie', async () => {
		const { event, jar } = request(`/login?return_url=${encodeURIComponent(PAGE)}`);
		const authorize = new URL(await redirectOf(login, event));

		expect(authorize.origin + authorize.pathname).toBe(
			'https://id.flyindycenter.com/oauth/authorize'
		);
		const state = authorize.searchParams.get('state');
		expect(state).toBeTruthy();
		expect(Object.fromEntries(authorize.searchParams)).toEqual({
			response_type: 'code',
			client_id: 'training-tools',
			redirect_uri: 'https://training.flyindycenter.com/login/callback',
			state
		});
		expect(jar.set).toEqual([
			{
				name: `training_login_${state}`,
				value: PAGE,
				options: { path: '/login', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600 }
			}
		]);
	});

	it('uses a new state each time', async () => {
		expect((await begun()).state).not.toBe((await begun()).state);
	});

	it('works on localhost, without Secure cookies', async () => {
		const { event, jar } = request('http://localhost:5173/login');
		const authorize = new URL(await redirectOf(login, event));

		expect(authorize.searchParams.get('redirect_uri')).toBe('http://localhost:5173/login/callback');
		expect(jar.set).toMatchObject([
			{ value: 'http://localhost:5173/', options: { secure: false } }
		]);
	});
});

describe('/login/callback', () => {
	it('exchanges the code, keeps the token on this host and goes back to the page', async () => {
		const { cookies, state } = await begun();
		const { event, identity, jar } = request(`/login/callback?code=abc&state=${state}`, cookies);

		expect(await redirectOf(callback, event)).toBe(PAGE);

		// An unregistered client has no secret, and identity refuses one that presents it.
		expect(identity.requests).toMatchObject([
			{
				url: 'https://id.flyindycenter.com/oauth/token',
				method: 'POST',
				authorization: null
			}
		]);
		expect(Object.fromEntries(new URLSearchParams(identity.requests[0].body))).toEqual({
			grant_type: 'authorization_code',
			code: 'abc',
			client_id: 'training-tools',
			redirect_uri: 'https://training.flyindycenter.com/login/callback'
		});
		// No domain: only training's own host is sent it.
		expect(jar.set).toEqual([
			{
				name: 'training_token',
				value: 'new-token',
				options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 3600 }
			}
		]);
		// The state is good for one sign-in.
		expect(jar.deleted).toEqual([{ name: `training_login_${state}`, path: '/login' }]);
	});

	it.each([
		['another host', 'https://example.com/teach'],
		['a protocol-relative host', '//example.com/teach'],
		['a backslashed host', '/\\example.com'],
		['another Indy Center host', 'https://library.flyindycenter.com/'],
		['another scheme', 'javascript:alert(1)'],
		['no URL at all', 'https://']
	])('goes to / when the return URL is %s', async (_, returnUrl) => {
		const { cookies, state } = await begun(returnUrl);
		const { event } = request(`/login/callback?code=abc&state=${state}`, cookies);

		expect(await redirectOf(callback, event)).toBe('https://training.flyindycenter.com/');
	});

	it('goes to / when the return URL cookie was changed to another host', async () => {
		const { state } = await begun();
		const { event } = request(`/login/callback?code=abc&state=${state}`, {
			[`training_login_${state}`]: 'https://example.com/'
		});

		expect(await redirectOf(callback, event)).toBe('https://training.flyindycenter.com/');
	});

	it('finishes two sign-ins begun at once, each on its own return URL', async () => {
		const first = await begun(`${TRAINING}/teach`);
		const second = await begun(`${TRAINING}/waitlist`);
		const { event, jar } = request(`/login/callback?code=abc&state=${first.state}`, {
			...first.cookies,
			...second.cookies
		});

		expect(await redirectOf(callback, event)).toBe(`${TRAINING}/teach`);
		expect(jar.deleted).toEqual([{ name: `training_login_${first.state}`, path: '/login' }]);

		const later = request(`/login/callback?code=def&state=${second.state}`, second.cookies);
		expect(await redirectOf(callback, later.event)).toBe(`${TRAINING}/waitlist`);
	});

	it.each([
		['no state', '/login/callback?code=abc'],
		['another state', '/login/callback?code=abc&state=other'],
		['an empty state', '/login/callback?code=abc&state='],
		['a state no cookie can be named by', '/login/callback?code=abc&state=%3B%20%0A']
	])('is a 400 with %s, setting no cookie and clearing none', async (_, href) => {
		const { cookies } = await begun();
		const { event, identity, jar } = request(href, cookies);

		expect(await thrownBy(callback, event)).toMatchObject({
			status: 400,
			body: { message: EXPIRED }
		});
		expect(jar.set).toEqual([]);
		// The sign-in in progress can still finish.
		expect(jar.deleted).toEqual([]);
		expect(identity.requests).toEqual([]);
	});

	it('is a 400 with no code', async () => {
		const { cookies, state } = await begun();
		const { event, jar } = request(`/login/callback?error=access_denied&state=${state}`, cookies);

		expect(await thrownBy(callback, event)).toMatchObject({
			status: 400,
			body: { message: EXPIRED }
		});
		expect(jar.set).toEqual([]);
	});

	const DOWN = 'Signing in did not work. Try again in a few minutes.';
	it.each([
		['refuses the code', 400, 400, EXPIRED],
		['fails', 503, 502, DOWN],
		['is unreachable', 'down' as const, 502, DOWN],
		['answers without a token', { token_type: 'Bearer' }, 502, DOWN]
	])('keeps no token when identity %s', async (_, token, status, message) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { cookies, state } = await begun();
		const { event, jar } = request(`/login/callback?code=abc&state=${state}`, cookies, { token });

		expect(await thrownBy(callback, event)).toMatchObject({ status, body: { message } });
		expect(jar.set).toEqual([]);
	});
});

describe('/logout', () => {
	it("clears the token and goes to identity's sign-out, with an absolute return URL", async () => {
		const { event, identity, jar } = request('/logout', { training_token: 'token' });

		expect(await redirectOf(logout, event)).toBe(
			'https://id.flyindycenter.com/logout?return_url=https%3A%2F%2Ftraining.flyindycenter.com%2F'
		);
		expect(jar.deleted).toEqual([{ name: 'training_token', path: '/' }]);
		expect(identity.requests).toEqual([]);
	});

	it('works with no session and while identity is down', async () => {
		const { event } = request('/logout', {}, { userinfo: 'down', token: 'down' });

		expect(await redirectOf(logout, event)).toBe(
			'https://id.flyindycenter.com/logout?return_url=https%3A%2F%2Ftraining.flyindycenter.com%2F'
		);
	});
});
