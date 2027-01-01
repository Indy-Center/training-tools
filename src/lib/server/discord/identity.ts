/**
 * Reading teachers from identity, by CID: `GET /api/users/{cid}`, as the
 * registered client `training-api` with `users:read`. Nothing is written there.
 * See decisions/0046-sign-in-through-identitys-oauth-flow.md
 *
 * Identity only has a user for someone who has signed in to an identity app.
 */
import { IDENTITY_TIMEOUT_MS, identityUrl, readToken, text } from '$lib/server/identity';

/** What identity holds of a teacher that this app shows: each null when not set. */
export type IdentityTeacher = {
	preferredName: string | null;
	initials: string | null;
	pronouns: string | null;
};

/** Each CID looked up is in exactly one of these. */
export type IdentityLookup = {
	/** By CID, for everyone identity knows. */
	known: Map<string, IdentityTeacher>;
	/** CIDs with no identity user: they have never signed in. */
	unknown: string[];
	/** CIDs identity couldn't be asked about this time, so it may know them after all. */
	failed: string[];
};

/**
 * Look each CID up, with one token for them all. Never throws: what couldn't be
 * read is in `failed`, which is every CID when there is no secret or no token.
 */
export async function lookUpTeachers(
	env: Partial<Env> | undefined,
	cids: readonly string[]
): Promise<IdentityLookup> {
	const lookup: IdentityLookup = { known: new Map(), unknown: [], failed: [] };
	if (cids.length === 0) return lookup;

	let token: string;
	try {
		token = await apiToken(env);
	} catch (err) {
		console.error('[training-tools] no token to look teachers up in identity with', err);
		return { ...lookup, failed: [...cids] };
	}

	const answers = await Promise.all(
		cids.map((cid) =>
			readTeacher(env, token, cid).catch((err) => {
				console.error('[training-tools] identity lookup failed for', cid, err);
				return 'failed' as const;
			})
		)
	);
	cids.forEach((cid, i) => {
		const answer = answers[i];
		if (answer === 'failed') lookup.failed.push(cid);
		else if (answer === 'unknown') lookup.unknown.push(cid);
		else lookup.known.set(cid, answer);
	});
	return lookup;
}

/** `training-api`'s token, or a throw when it can't have one. */
async function apiToken(env: Partial<Env> | undefined): Promise<string> {
	const id = env?.IDENTITY_API_CLIENT_ID;
	const secret = env?.IDENTITY_API_CLIENT_SECRET;
	if (!id || !secret) throw new Error('IDENTITY_API_CLIENT_SECRET is not set');

	const response = await fetch(identityUrl(env, '/oauth/token'), {
		method: 'POST',
		body: new URLSearchParams({
			grant_type: 'client_credentials',
			client_id: id,
			client_secret: secret,
			scope: 'users:read'
		}),
		signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS)
	});
	return (await readToken(response)).token;
}

async function readTeacher(
	env: Partial<Env> | undefined,
	token: string,
	cid: string
): Promise<IdentityTeacher | 'unknown'> {
	const response = await fetch(identityUrl(env, `/api/users/${encodeURIComponent(cid)}`), {
		headers: { Authorization: `Bearer ${token}` },
		signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS)
	});
	if (response.status === 404) return 'unknown';
	if (!response.ok) throw new Error(`/api/users answered ${response.status}`);

	const user = (await response.json()) as Record<string, unknown>;
	if (typeof user.sub !== 'string') throw new Error('/api/users answered without a user');
	return {
		preferredName: text(user.preferred_name),
		initials: text(user.operating_initials),
		pronouns: text(user.pronouns)
	};
}
