import { error, redirect } from '@sveltejs/kit';
import { enrollmentPagePath } from '$lib/card-page';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import { getEnrollmentByIssueKey } from '$lib/server/enrollments/card-page';
import type { PageServerLoad } from './$types';

/**
 * The card page moved to its request's page, `/students/{cid}/enrollments/{key}`.
 * The key alone doesn't name the student, so the request is looked up first.
 * Training admins only, as the page was: anyone else learns no CID from it.
 */
export const load: PageServerLoad = async ({ locals, params }) => {
	requireRole(locals, isTrainingAdmin);

	const enrollment = await getEnrollmentByIssueKey(locals.db, params.issueKey);
	if (!enrollment) error(404, `No enrollment in the app for ${params.issueKey}.`);

	redirect(308, enrollmentPagePath(enrollment.cid, params.issueKey));
};
