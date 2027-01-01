import { error } from '@sveltejs/kit';
import { requireSession } from '$lib/server/guards';
import { readOwnRecord } from '$lib/server/own-records';
import type { PageServerLoad } from './$types';

/**
 * `/records/[id]`: one of the signed-in student's own CTRS records of Indy
 * Center that no gradesheet filed, by VATUSA's id. Anything else is a 404.
 * Its notes are VATUSA's HTML, already cleaned.
 */
export const load: PageServerLoad = async ({ locals, params, platform }) => {
	const session = requireSession(locals);
	const found = await readOwnRecord(locals.db, platform?.env, session.user.cid, params.id, {
		now: new Date()
	});
	if (!found) error(404, 'Not found');
	return found;
};
