import type { Cookies, RequestEvent } from '@sveltejs/kit';
import type { Session } from '$lib/user';

/**
 * Signing in through identity's OAuth flow, and reading who is signed in.
 *
 * This app is an unregistered first-party client, which identity allows on
 * `*.flyindycenter.com` and localhost: its id is a label, and it has no secret.
 * It must stay unregistered: a registered client has to present its secret and
 * an exact redirect URI at sign-in.
 * See decisions/0046-sign-in-through-identitys-oauth-flow.md
 *
 * Reading *other* members is a separate, registered client: see
 * `./discord/identity.ts`.
 */

/** Identity's access token, in a cookie on this app's own host. */
const TOKEN_COOKIE = 'training_token';

/** How long identity may take to answer before it counts as down. */
export const IDENTITY_TIMEOUT_MS = 5_000;

/**
 * A URL on identity: `PUBLIC_IDENTITY_URL` (wrangler.jsonc in production,
 * .dev.vars locally), or a locally-running identity when that is unset.
 */
export function identityUrl(env: Partial<Env> | undefined, path: string): string {
	return `${env?.PUBLIC_IDENTITY_URL || 'http://localhost:8787'}${path}`;
}

/**
 * Cookies are Secure except on http://localhost, where some browsers refuse
 * Secure ones. None has a domain, so only this app's own host is sent them.
 */
function cookieOptions(url: URL, path: string) {
	return { path, httpOnly: true, sameSite: 'lax', secure: url.hostname !== 'localhost' } as const;
}

/**
 * A sign-in in progress: a cookie named by the state identity echoes back,
 * holding the page to go back to. One each, so that signing in from two tabs at
 * once works.
 */
const signInCookie = (state: string) => `training_login_${state}`;
const SIGN_IN_PATH = '/login';

/** How long a member has to sign in at VATSIM. */
const SIGN_IN_MAX_AGE_SECONDS = 10 * 60;

export function beginSignIn(event: RequestEvent, state: string, returnUrl: string): void {
	event.cookies.set(signInCookie(state), returnUrl, {
		...cookieOptions(event.url, SIGN_IN_PATH),
		maxAge: SIGN_IN_MAX_AGE_SECONDS
	});
}

/**
 * The page to go back to after the sign-in with this state, or null when this
 * browser began none. Clears it: each state is good for one callback.
 */
export function endSignIn(cookies: Cookies, state: string): string | null {
	const returnUrl = cookies.get(signInCookie(state));
	if (!returnUrl) return null;
	cookies.delete(signInCookie(state), { path: SIGN_IN_PATH });
	return returnUrl;
}

export function setToken(event: RequestEvent, token: string, maxAge: number | undefined): void {
	event.cookies.set(TOKEN_COOKIE, token, { ...cookieOptions(event.url, '/'), maxAge });
}

export function clearToken(cookies: Cookies): void {
	cookies.delete(TOKEN_COOKIE, { path: '/' });
}

function client(event: RequestEvent) {
	return {
		client_id: event.platform?.env.IDENTITY_CLIENT_ID || 'training-tools',
		redirect_uri: `${event.url.origin}/login/callback`
	};
}

/** Where the browser goes to sign in. Identity sends it back to `/login/callback`. */
export function authorizeUrl(event: RequestEvent, state: string): string {
	const query = new URLSearchParams({ response_type: 'code', ...client(event), state });
	return identityUrl(event.platform?.env, `/oauth/authorize?${query}`);
}

/** The access token for a sign-in's code, or null when identity refuses the code. */
export async function exchangeCode(
	event: RequestEvent,
	code: string
): Promise<{ token: string; maxAge: number | undefined } | null> {
	const response = await fetch(identityUrl(event.platform?.env, '/oauth/token'), {
		method: 'POST',
		body: new URLSearchParams({ grant_type: 'authorization_code', code, ...client(event) }),
		signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS)
	});
	if (response.status === 400) return null;
	return readToken(response);
}

/** The token in an `/oauth/token` answer. Throws when there is none. */
export async function readToken(
	response: Response
): Promise<{ token: string; maxAge: number | undefined }> {
	if (!response.ok) throw new Error(`/oauth/token answered ${response.status}`);
	const { access_token, expires_in } = (await response.json()) as Record<string, unknown>;
	if (typeof access_token !== 'string' || !access_token) {
		throw new Error('/oauth/token answered without a token');
	}
	return {
		token: access_token,
		maxAge: typeof expires_in === 'number' ? expires_in : undefined
	};
}

/**
 * `returnUrl` when it is one of this app's own, else its home page. Always
 * absolute, so that a path such as `//example.com` can never be read as another
 * host.
 */
export function ownUrl(returnUrl: string | null | undefined, here: URL): string {
	const home = `${here.origin}/`;
	if (!returnUrl || !URL.canParse(returnUrl, here.origin)) return home;
	const url = new URL(returnUrl, here.origin);
	return url.origin === here.origin ? url.href : home;
}

/**
 * Who is signed in, asked of identity on every request so that a sign-out, a
 * ban or a role change counts at once. Null when there is no token, when
 * identity refuses it (the cookie is cleared), or when identity cannot answer
 * (the cookie is kept, for when it can).
 */
export async function getSession(event: RequestEvent): Promise<Session | null> {
	const token = event.cookies.get(TOKEN_COOKIE);
	if (!token) return null;

	try {
		const response = await fetch(identityUrl(event.platform?.env, '/oauth/userinfo'), {
			headers: { Authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS)
		});
		if (response.status === 401) {
			clearToken(event.cookies);
			return null;
		}
		if (!response.ok) throw new Error(`/oauth/userinfo answered ${response.status}`);
		return toSession(await response.json());
	} catch (err) {
		console.error('[training-tools] identity could not say who is signed in', err);
		return null;
	}
}

/** The one place identity's claims become a session. */
function toSession(claims: Record<string, unknown>): Session {
	const { sub, roles } = claims;
	if (typeof sub !== 'string' || !sub || !Array.isArray(roles)) {
		throw new Error('/oauth/userinfo answered without sub or roles');
	}
	return {
		user: {
			cid: sub,
			name: text(claims.name),
			rating: text(claims.rating),
			division: text(claims.division),
			email: text(claims.email),
			operatingInitials: text(claims.operating_initials),
			discordId: text(claims.discord_id)
		},
		roles
	};
}

/** A claim's text, or null when it is missing or blank. */
export function text(claim: unknown): string | null {
	return (typeof claim === 'string' && claim.trim()) || null;
}
