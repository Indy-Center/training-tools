import { error, fail } from '@sveltejs/kit';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import { readEnrollmentPage } from '$lib/server/enrollment-page';
import { getEnrollmentByIssueKey } from '$lib/server/enrollments/card-page';
import { cardEditInput, editCard } from '$lib/server/enrollments/edit-card';
import { staffActions } from '$lib/server/enrollments/student-actions';
import { ADMIN_REMOVAL_REASON_CHOICES } from '$lib/server/jira/fields';
import { INITIALS_UNAVAILABLE, readTeachers, requestReads } from '$lib/server/teachers';
import { displayName } from '$lib/user';
import type { Actions, PageServerLoad } from './$types';

/**
 * One request for training, by its TRK key, under the controller who made it:
 * the request, its card read live from Jira, and its training records.
 *
 * Training admins only, checked here and in every action: `handle` only checks
 * for a session, and a form action runs before any load. A key that isn't this
 * controller's request is a 404.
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
		// Remove's reasons, and Enrollment details' on a move to Removed: the four
		// an admin may choose.
		removalReasons: ADMIN_REMOVAL_REASON_CHOICES
	};
};

/**
 * The header's actions: `/waitlist`'s for the request, from the
 * student-actions module, each posting its `id` and checking the role itself.
 * And Enrollment details' save, `edit`.
 */
export const actions: Actions = {
	...staffActions,

	/**
	 * Enrollment details: the card's stage, dates and examiner in one save. The
	 * card and its moves are read again in `editCard()`; nothing posted about
	 * them is trusted.
	 */
	edit: async ({ locals, params, request, platform }) => {
		const session = requireRole(locals, isTrainingAdmin);

		// The card's examiner is a teacher's initials, and the passes that follow a
		// save match teachers by theirs: while identity can't be asked, nothing is saved.
		const { failed } = await readTeachers(locals.db, requestReads({ locals, platform }));
		if (failed.length > 0) return fail(503, { editError: INITIALS_UNAVAILABLE });

		const enrollment = await getEnrollmentByIssueKey(locals.db, params.key);
		if (!enrollment || enrollment.cid !== params.cid) {
			return fail(404, { editError: `No enrollment in the app for ${params.key}.` });
		}

		const result = await editCard(
			locals.db,
			platform?.env,
			enrollment,
			displayName(session.user),
			cardEditInput(await request.formData())
		);
		if (!result.ok) return fail(result.status, { editError: result.message });

		return { edited: params.key };
	}
};
