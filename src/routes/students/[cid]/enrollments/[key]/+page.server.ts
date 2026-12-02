import { error } from '@sveltejs/kit';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import { readEnrollmentPage } from '$lib/server/enrollment-page';
import { requestActions } from '$lib/server/enrollments/request-actions';
import { ADMIN_REMOVAL_REASON_CHOICES } from '$lib/server/jira/fields';
import { requestReads } from '$lib/server/teachers';
import type { Actions, PageServerLoad } from './$types';

/**
 * One request for training, by its TRK key, under the controller who made it:
 * the request, its card read live from Jira, and its training records.
 *
 * Training admins only, checked here and in every action (decisions/0004). A
 * key that isn't this controller's request is a 404.
 */
export const load: PageServerLoad = async ({ locals, params, platform }) => {
	requireRole(locals, isTrainingAdmin);

	const data = await readEnrollmentPage(
		locals.db,
		platform?.env,
		requestReads({ locals, platform }),
		params.cid,
		params.key,
		new Date()
	);
	if (!data) error(404, `No enrollment in the app for ${params.key}.`);

	return {
		...data,
		// Remove's reasons: the four an admin may choose.
		removalReasons: ADMIN_REMOVAL_REASON_CHOICES
	};
};

/**
 * The header's actions: `/waitlist`'s for the request, each posting its `id`
 * and checking the role itself.
 */
export const actions: Actions = { ...requestActions };
