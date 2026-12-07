import { redirect, type Handle } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { colorSchemeHandle } from '@indy-center/centerline-svelte/hooks';
import { actingAs } from '$lib/server/activity';
import { drizzle } from '$lib/server/db';
import { getSession } from '$lib/server/identity';
import { loginUrl } from '$lib/identity-links';
import { recordRosterEmail } from '$lib/server/roster';
import { email } from '$lib/user';
import { isTrainingAdmin } from '$lib/utils/permissions';

/**
 * Signing in and out. No session is read for these: they need none, and signing
 * out must work while identity is down.
 */
const SIGN_IN_PATHS = ['/login', '/login/callback', '/logout'];

/**
 * Paths reachable without a session. Everything else redirects to `/login`.
 *
 * `/` is public only so it can render a sign-in call to action — redirecting
 * straight to sign-in would give anonymous visitors no landing page at all.
 * This app is training-only, so there is nothing else worth showing before
 * sign-in.
 *
 * Being public makes `/` the one page whose form actions can be reached with no
 * session, so they check for one themselves.
 *
 * `/waitlist` is **not** here: the waitlist is for signed-in VATSIM members.
 *
 * `/api/jira/webhook` is public because Jira has no session. It is **not**
 * unauthenticated: it verifies Jira's HMAC signature before doing anything, and
 * only ever re-reads an issue from Jira. Anything added here must carry its own
 * check the same way.
 */
const PUBLIC_PATHS = ['/', '/api/jira/webhook', ...SIGN_IN_PATHS];

/**
 * Paths for training admins (`training:admin`) only: everything under `/admin`,
 * the course list and each course's page. Anyone else signed in is sent home,
 * as the pages' own checks send them. A `+server.ts` added under either is
 * covered here, where no load runs.
 */
const ADMIN_PATHS = ['/admin', '/stats/courses'];

function isUnder(paths: string[], pathname: string): boolean {
	return paths.some((p) => pathname === p || (p !== '/' && pathname.startsWith(p + '/')));
}

// Matches community-website: locals.db is always present so feature code can use
// it without null checks. If the binding is genuinely missing the failure shows
// up on the first query rather than on every request, including public ones.
const dbHandle: Handle = async ({ event, resolve }) => {
	event.locals.db = drizzle(event.platform?.env.DB!);
	return resolve(event);
};

/**
 * Loads the session once per request, then gates.
 *
 * The gate lives here rather than in a +layout.server.ts on purpose: a layout's
 * server load does not re-run on navigation beneath it unless a dependency
 * changes, form actions run before any load, and +server.ts endpoints never run
 * one at all. A layout gate covers the first view and then quietly stops, so a
 * revoked session keeps working until a full reload.
 * See decisions/0004-gate-in-handle-not-layout.md
 */
const authHandle: Handle = async ({ event, resolve }) => {
	const { pathname } = event.url;
	event.locals.session = isUnder(SIGN_IN_PATHS, pathname) ? null : await getSession(event);

	if (!event.locals.session && !isUnder(PUBLIC_PATHS, pathname)) {
		redirect(302, loginUrl(event.url.href));
	}

	if (isUnder(ADMIN_PATHS, pathname) && !isTrainingAdmin(event.locals.session?.roles)) {
		redirect(303, '/');
	}

	// What this request changes is logged under them (`actorOf()`). Never a GET:
	// a card read back while a page loads was not changed by whoever opened it.
	if (event.locals.session && event.request.method !== 'GET') {
		actingAs(event.locals.db, event.locals.session.user.cid);
	}

	return resolve(event);
};

/**
 * Keeps `roster_members.email` current from identity.
 *
 * VATUSA's public roster never includes emails, so signing in is the only time
 * we learn one. Off the response path via `waitUntil`, and any failure is only
 * logged: this is bookkeeping, and must never be why a page fails to load.
 */
const emailHandle: Handle = async ({ event, resolve }) => {
	const user = event.locals.session?.user;
	const address = user ? email(user) : undefined;

	if (user && address) {
		const write = recordRosterEmail(event.locals.db, user.cid, address).catch((err) =>
			console.error('[training-tools] recordRosterEmail failed', err)
		);
		event.platform?.ctx?.waitUntil(write);
	}

	return resolve(event);
};

/**
 * Writes `data-theme` onto `<html>` from the shared `indy-color-scheme` cookie,
 * dark when the member hasn't chosen. The root layout's `setColorScheme` takes
 * the same fallback.
 *
 * Centerline 0.4.0 types `resolve` as always returning a promise, which Kit 2's
 * may not, so it gets one that does.
 */
const colorScheme = colorSchemeHandle({ fallback: 'dark' });
const themeHandle: Handle = ({ event, resolve }) =>
	colorScheme({ event, resolve: async (event, opts) => resolve(event, opts) });

export const handle = sequence(themeHandle, dbHandle, authHandle, emailHandle);
