import { requireSession } from '$lib/server/guards';
import { readOwnRecords } from '$lib/server/own-records';
import type { PageServerLoad } from './$types';

/**
 * `/records`: the signed-in student's own training records, newest first.
 * Their gradesheets, and Indy Center's CTRS records with none; other
 * facilities' are left out. When VATUSA can't be read the gradesheets still
 * show, with a line saying so.
 */
export const load: PageServerLoad = async ({ locals, platform }) => {
	const session = requireSession(locals);
	return readOwnRecords(locals.db, platform?.env, session.user.cid, { now: new Date() });
};
