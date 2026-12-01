import { redirect } from '@sveltejs/kit';
import { authorizeUrl, beginSignIn, ownUrl } from '$lib/server/identity';
import type { RequestHandler } from './$types';

/** Starts signing in: `?return_url=` is the page to come back to. */
export const GET: RequestHandler = (event) => {
	const state = crypto.randomUUID();
	beginSignIn(event, state, ownUrl(event.url.searchParams.get('return_url'), event.url));
	redirect(302, authorizeUrl(event, state));
};
