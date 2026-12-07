import { error } from '@sveltejs/kit';
import { findCourse } from '$lib/courses';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireSession } from '$lib/server/guards';
import { readRequestRecords } from '$lib/server/enrollment-page';
import { getEnrollmentByIssueKey } from '$lib/server/enrollments/card-page';
import { openRequestPage } from '$lib/server/enrollments/student-actions';
import { getPeople } from '$lib/server/roster';
import { requestReads } from '$lib/server/teachers';
import type { PageServerLoad } from './$types';

/**
 * A request's training records page: VATUSA's records narrowed to the request
 * and every gradesheet of it (`readRequestRecords()`), for whoever may open
 * the request's page. Its timeline links here. Who may open it is the request
 * page's gate, `openRequestPage()`; anyone else, and a key that isn't this
 * controller's request, is a 404. The page has no actions.
 */
export const load: PageServerLoad = async ({ locals, params, platform }) => {
	const session = requireSession(locals);
	const now = new Date();
	const missing = () => error(404, `No enrollment in the app for ${params.key}.`);

	const enrollment = await getEnrollmentByIssueKey(locals.db, params.key);
	if (!enrollment || enrollment.cid !== params.cid) missing();

	const opener = await openRequestPage(
		platform?.env,
		locals.db,
		requestReads({ locals, platform }),
		session,
		enrollment!,
		now
	);
	if (!opener) missing();

	const admin = opener!.staff && isTrainingAdmin(session.roles);
	const viewer = !opener!.staff
		? ('teacher' as const)
		: admin
			? ('admin' as const)
			: ('staff' as const);
	const [records, people] = await Promise.all([
		readRequestRecords(locals.db, platform?.env, enrollment!, viewer, session, now),
		getPeople(locals.db)
	]);

	return {
		/** Whose trail the breadcrumbs follow, as on the request's page. */
		viewer,
		person: {
			cid: enrollment!.cid,
			name: people.get(enrollment!.cid)?.name ?? enrollment!.submittedName
		},
		request: {
			key: params.key,
			course: enrollment!.course,
			courseName: findCourse(enrollment!.course)?.name ?? enrollment!.course
		},
		...records
	};
};
