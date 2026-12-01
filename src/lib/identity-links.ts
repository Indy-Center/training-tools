/**
 * Links to this app's own `/login` and `/logout`, which start identity's OAuth
 * flow and end it.
 *
 * Client-safe on purpose: the header renders these, and anything under
 * $lib/server is server-only. Reading a session lives in
 * $lib/server/identity.ts instead.
 *
 * The return URL is absolute: pass `page.url.href` / `event.url.href`, never
 * anything derived from `window.location`, which is undefined during SSR.
 *
 * Both are server endpoints, so a link to one needs `data-sveltekit-reload`.
 */

export function loginUrl(returnUrl: string): string {
	return `/login?return_url=${encodeURIComponent(returnUrl)}`;
}

export const LOGOUT_URL = '/logout';
