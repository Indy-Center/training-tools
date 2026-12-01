import { redirect } from '@sveltejs/kit';
import { clearToken, identityUrl } from '$lib/server/identity';
import type { RequestHandler } from './$types';

/** Signs out here, then everywhere: identity ends every session the member has. */
export const GET: RequestHandler = ({ cookies, platform, url }) => {
	clearToken(cookies);
	// Identity refuses a bare path.
	const query = new URLSearchParams({ return_url: `${url.origin}/` });
	redirect(302, identityUrl(platform?.env, `/logout?${query}`));
};
