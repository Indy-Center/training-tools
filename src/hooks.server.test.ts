import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
// @ts-expect-error SvelteKit ships no types for its internal server module.
import { with_request_store } from '@sveltejs/kit/internal/server';
import { handle as chainedHandle } from './hooks.server';
import { actorOf } from '$lib/server/activity';
import { CLAIMS, IDENTITY_ENV, cookieJar, fakeIdentity } from '$lib/testing/identity';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/**
 * `handle` is a `sequence`, which SvelteKit runs inside a request store; run it
 * in one with tracing off, as the server does by default.
 */
const handle: typeof chainedHandle = (input) => {
	const event = Object.assign(input.event, {
		tracing: { enabled: false, root: {}, current: {} }
	});
	const state = {
		tracing: { record_span: ({ fn }: { fn: (span: object) => unknown }) => fn({}) }
	};
	return with_request_store({ event, state } as never, () => chainedHandle({ ...input, event }));
};

const TRAINING = 'https://training.flyindycenter.com';

function requestTo(
	path: string,
	opts: {
		cookies?: Record<string, string>;
		identity?: Parameters<typeof fakeIdentity>[0];
		method?: string;
	} = {}
) {
	const identity = fakeIdentity(opts.identity);
	vi.stubGlobal('fetch', identity.fetch);
	const jar = cookieJar(opts.cookies);
	const waits: Promise<unknown>[] = [];
	const event = {
		url: new URL(path, TRAINING),
		request: new Request(new URL(path, TRAINING), { method: opts.method ?? 'GET' }),
		cookies: jar.cookies,
		platform: {
			env: IDENTITY_ENV,
			ctx: { waitUntil: (wait: Promise<unknown>) => waits.push(wait) }
		},
		locals: {}
	} as unknown as RequestEvent;
	return { event, identity, jar, waits };
}

const signedIn = { training_token: 'token' };
const ok = () => vi.fn(async () => new Response('ok'));
/** No roster to write the email to: keep the request quiet about it. */
const noEmail = { ...CLAIMS, email: null };

const GATED = '/students?q=jo';
const toSignIn = {
	status: 302,
	location: '/login?return_url=https%3A%2F%2Ftraining.flyindycenter.com%2Fstudents%3Fq%3Djo'
};

describe('handle, and who the log names', () => {
	const actor = async (method: string, cookies?: Record<string, string>) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { event, waits } = requestTo('/', { cookies, method });
		await handle({ event, resolve: ok() });
		await Promise.all(waits);
		return actorOf(event.locals.db);
	};

	it('names the signed-in member on a request that changes something', async () => {
		expect(await actor('POST', signedIn)).toBe('1000002');
	});

	it('names nobody on a page load, or for someone signed out', async () => {
		expect(await actor('GET', signedIn)).toBeNull();
		expect(await actor('POST')).toBeNull();
	});
});

describe('handle, on a gated page', () => {
	it('lets a signed-in member through, with the session mapped from their claims', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { event, identity, waits } = requestTo(GATED, { cookies: signedIn });
		const resolve = ok();

		await handle({ event, resolve });
		await Promise.all(waits);

		expect(resolve).toHaveBeenCalled();
		expect(identity.requests).toMatchObject([
			{ url: 'https://id.flyindycenter.com/oauth/userinfo', authorization: 'Bearer token' }
		]);
		expect(event.locals.session).toEqual({
			user: {
				cid: '1000002',
				name: 'Jo Rivera',
				rating: 'S2',
				division: 'USA',
				email: 'jo@example.com',
				operatingInitials: 'JR',
				discordId: null
			},
			roles: ['training:admin']
		});
	});

	it('gives a member identity knows little about a session with nothing made up', async () => {
		const { event } = requestTo(GATED, {
			cookies: signedIn,
			identity: {
				userinfo: {
					...noEmail,
					name: ' ',
					rating: null,
					division: null,
					operating_initials: null,
					roles: []
				}
			}
		});

		await handle({ event, resolve: ok() });

		expect(event.locals.session).toEqual({
			user: {
				cid: '1000002',
				name: null,
				rating: null,
				division: null,
				email: null,
				operatingInitials: null,
				discordId: null
			},
			roles: []
		});
	});

	it('asks identity on every request, so a role taken away is gone at once', async () => {
		const before = requestTo(GATED, { cookies: signedIn, identity: { userinfo: noEmail } });
		await handle({ event: before.event, resolve: ok() });
		const after = requestTo(GATED, {
			cookies: signedIn,
			identity: { userinfo: { ...noEmail, roles: [] } }
		});
		await handle({ event: after.event, resolve: ok() });

		expect(before.event.locals.session?.roles).toEqual(['training:admin']);
		expect(after.event.locals.session?.roles).toEqual([]);
	});

	it('sends a visitor with no cookie to sign in, with an absolute return URL', async () => {
		const { event, identity, jar } = requestTo(GATED);
		const resolve = ok();

		await expect(handle({ event, resolve })).rejects.toMatchObject(toSignIn);
		expect(resolve).not.toHaveBeenCalled();
		expect(identity.requests).toEqual([]);
		expect(jar.deleted).toEqual([]);
	});

	it('reads no session from the cookie of the sign-in this replaced', async () => {
		const { event, identity } = requestTo(GATED, { cookies: { fic_session: 'old' } });

		await expect(handle({ event, resolve: ok() })).rejects.toMatchObject(toSignIn);
		expect(identity.requests).toEqual([]);
	});

	it('sends a member whose token identity refuses to sign in, and clears the cookie', async () => {
		const { event, jar } = requestTo(GATED, { cookies: signedIn, identity: { userinfo: 401 } });

		await expect(handle({ event, resolve: ok() })).rejects.toMatchObject(toSignIn);
		expect(jar.deleted).toEqual([{ name: 'training_token', path: '/' }]);
	});

	it.each([
		['is unreachable', 'down' as const],
		['answers with a server error', 503],
		['answers without a CID', { name: 'Nobody', roles: [] }]
	])('signs the request out but keeps the cookie when identity %s', async (_, userinfo) => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { event, jar } = requestTo(GATED, { cookies: signedIn, identity: { userinfo } });

		await expect(handle({ event, resolve: ok() })).rejects.toMatchObject(toSignIn);
		expect(jar.deleted).toEqual([]);
		expect(jar.set).toEqual([]);
		expect(logged).toHaveBeenCalled();
	});
});

describe('handle, on a public path', () => {
	it.each(['/', '/api/jira/webhook', '/login', '/login/callback', '/logout'])(
		'lets a visitor with no session reach %s',
		async (path) => {
			const { event } = requestTo(path);
			const resolve = ok();

			await handle({ event, resolve });

			expect(resolve).toHaveBeenCalled();
			expect(event.locals.session).toBeNull();
		}
	);

	it.each(['/login', '/login/callback', '/logout'])(
		'reads no session on %s, so it works while identity is down',
		async (path) => {
			const { event, identity } = requestTo(path, {
				cookies: signedIn,
				identity: { userinfo: 'down' }
			});
			const resolve = ok();

			await handle({ event, resolve });

			expect(resolve).toHaveBeenCalled();
			expect(identity.requests).toEqual([]);
		}
	);

	it('knows a signed-in member on /', async () => {
		const { event } = requestTo('/', { cookies: signedIn, identity: { userinfo: noEmail } });

		await handle({ event, resolve: ok() });

		expect(event.locals.session?.user.cid).toBe('1000002');
	});

	it('shows / signed out, keeping the cookie, while identity is down', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { event, jar } = requestTo('/', {
			cookies: signedIn,
			identity: { userinfo: 'down' }
		});
		const resolve = ok();

		await handle({ event, resolve });

		expect(resolve).toHaveBeenCalled();
		expect(event.locals.session).toBeNull();
		expect(jar.deleted).toEqual([]);
	});

	it.each(['/loginx', '/logouts', '/waitlist'])('still gates %s', async (path) => {
		const { event } = requestTo(path);

		await expect(handle({ event, resolve: ok() })).rejects.toMatchObject({ status: 302 });
	});
});

describe('handle, on the admin and course pages', () => {
	const staffOnly = {
		...noEmail,
		roles: ['training:students:manage', 'training:teachers:manage', 'training:certifications:edit']
	};
	const ADMIN_ONLY = [
		'/admin',
		'/admin?/retry',
		'/admin/audit',
		'/admin/cards/TRK-1',
		'/stats/courses',
		'/stats/courses/S-GC',
		'/stats/courses/S-GC?/switch'
	];

	it.each(ADMIN_ONLY)('lets a training admin reach %s', async (path) => {
		const { event } = requestTo(path, { cookies: signedIn, identity: { userinfo: noEmail } });
		const resolve = ok();

		await handle({ event, resolve });

		expect(resolve).toHaveBeenCalled();
	});

	it.each(ADMIN_ONLY)('sends staff without training:admin home from %s', async (path) => {
		const { event } = requestTo(path, { cookies: signedIn, identity: { userinfo: staffOnly } });
		const resolve = ok();

		await expect(handle({ event, resolve })).rejects.toMatchObject({
			status: 303,
			location: '/'
		});
		expect(resolve).not.toHaveBeenCalled();
	});

	it('sends a visitor with no session to sign in, not home', async () => {
		const { event } = requestTo('/stats/courses/S-GC');

		await expect(handle({ event, resolve: ok() })).rejects.toMatchObject({
			status: 302,
			location:
				'/login?return_url=https%3A%2F%2Ftraining.flyindycenter.com%2Fstats%2Fcourses%2FS-GC'
		});
	});

	it.each(['/stats', '/stats/coursesx', '/adminx'])('leaves %s to any member', async (path) => {
		const { event } = requestTo(path, { cookies: signedIn, identity: { userinfo: staffOnly } });
		const resolve = ok();

		await handle({ event, resolve });

		expect(resolve).toHaveBeenCalled();
	});
});

describe('handle, on the colour scheme', () => {
	const TEMPLATE =
		'<!doctype html><html lang="en"><head>' +
		'<script>/* @indy-center/centerline-svelte color scheme */</script>' +
		'</head><body></body></html>';

	/** Renders the page through whatever `transformPageChunk` the chain asks for. */
	async function render(cookies: Record<string, string>) {
		const { event } = requestTo('/', { cookies });
		const response = await handle({
			event,
			resolve: async (_event, opts) =>
				new Response((await opts?.transformPageChunk?.({ html: TEMPLATE, done: true })) ?? TEMPLATE)
		});
		return response.text();
	}

	it('serves dark to a visitor with no cookie', async () => {
		expect(await render({})).toContain('<html data-theme="dark" lang="en">');
	});

	it('serves light to a visitor whose cookie chose it', async () => {
		expect(await render({ 'indy-color-scheme': 'light' })).toContain(
			'<html data-theme="light" lang="en">'
		);
	});
});
