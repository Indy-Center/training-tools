import { readTimeZone } from '@indy-center/centerline-svelte/server';
import { getOwnStanding } from '$lib/server/enrollments/own-standing';
import { hasRecordsToShow } from '$lib/server/own-records';
import { getActiveTeacher } from '$lib/server/teachers';
import { hasFinishedTraining } from '$lib/training-flow';
import type { LayoutServerLoad } from './$types';

/**
 * Header data and the member's time zone only. Nothing here gates anything —
 * per ADR 0004 a layout load is the wrong place for that, and every route
 * checks access itself.
 */
export const load: LayoutServerLoad = async ({ locals, cookies, platform }) => {
	const session = locals.session;

	const teacher = session ? await getActiveTeacher(locals.db, session.user.cid) : null;

	// Only teachers are ever sent from `/` to `/teach`, so only they need their
	// standing read here. A request at Audit is closed to them, and its course
	// counts as held (decisions/0050).
	const standing = teacher ? await getOwnStanding(locals) : null;
	const landsOnTeach =
		standing !== null &&
		hasFinishedTraining({ hasOpenRequest: standing.open !== null, held: standing.heldForNext });

	// For the header's Training records link: a gradesheet, an open request, or
	// an Indy Center CTRS record (VATUSA through the shared 15-minute cache).
	const hasRecords = session
		? await hasRecordsToShow(locals.db, platform?.env, session.user.cid, { now: new Date() })
		: false;

	return {
		user: session?.user,
		hasRecords,
		roles: session?.roles ?? [],
		// So the header can offer /teach. Being a teacher comes from the VATUSA
		// roster, not an identity role, so the roles above cannot say it.
		isTeacher: teacher !== null,
		// A teacher with nothing left to take as a student: for them the site opens
		// on `/teach`, so the header links to the student view by name instead of
		// to the bare `/`, which would bounce.
		landsOnTeach,
		// From the shared `indy-time-zone` cookie alone: identity has no time-zone
		// field yet, so there is no profile setting to fall back on.
		timeZone: readTimeZone(cookies)
	};
};
