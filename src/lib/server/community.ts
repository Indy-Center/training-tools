/**
 * community-website over the `COMMUNITY` service binding: a teacher's bio, for
 * the student's "Your teacher" panel. The bio stays the site's; nothing is kept.
 *
 * There is no types package: this copies `CommunityRpc` from community-website's
 * README ("RPC for other Workers"), and is kept in step with it by hand.
 */

export interface CommunityRpc extends Rpc.WorkerEntrypointBranded {
	getBio(cid: string): Promise<string | null>;
}

/** How long a page waits for a bio before it goes without. */
export const BIO_TIMEOUT_MS = 2000;

/** The `COMMUNITY` binding, typed; undefined when it is not bound. */
function community(env: Partial<Env> | undefined): Service<CommunityRpc> | undefined {
	return (env as { COMMUNITY?: Service<CommunityRpc> } | undefined)?.COMMUNITY;
}

/**
 * A member's bio by CID, plain text with its line breaks, or null when they
 * have none, there is no binding, the call fails or nothing answers within
 * `BIO_TIMEOUT_MS`. Never throws: the panel goes without, and the reason is
 * logged (never the CID).
 */
export async function readBio(env: Partial<Env> | undefined, cid: string): Promise<string | null> {
	const binding = community(env);
	if (!binding) {
		console.warn('[training-tools] no COMMUNITY binding; a teacher is shown without their bio');
		return null;
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error(`no answer in ${BIO_TIMEOUT_MS / 1000} seconds`)),
				BIO_TIMEOUT_MS
			);
		});
		const bio = await Promise.race([Promise.resolve().then(() => binding.getBio(cid)), timeout]);
		return typeof bio === 'string' ? bio : null;
	} catch (err) {
		console.error(
			"[training-tools] a teacher's bio could not be read:",
			err instanceof Error ? err.message : err
		);
		return null;
	} finally {
		clearTimeout(timer);
	}
}
