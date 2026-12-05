import { error } from '@sveltejs/kit';
import { findCourse } from '$lib/courses';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireSession } from '$lib/server/guards';
import { readLessonPlans } from '$lib/server/enrollment-page';
import { readRequestReport } from '$lib/server/courses/report';
import { getEnrollmentByIssueKey } from '$lib/server/enrollments/card-page';
import { openRequestPage } from '$lib/server/enrollments/student-actions';
import { getPeople } from '$lib/server/roster';
import { requestReads } from '$lib/server/teachers';
import type { PageServerLoad } from './$types';

/**
 * A request's report page: its Lesson plans, for whoever may open the
 * request's page, and its report (Averages, Reasons, Times;
 * `$lib/server/courses/report`), read for a training admin alone. Who may open
 * it is the request page's gate, `openRequestPage()`; anyone else, and a key
 * that isn't this controller's request, is a 404. The page has no actions.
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
	const [plans, { report, unreadable: reportUnreadable }, people] = await Promise.all([
		readLessonPlans(locals.db, platform?.env, enrollment!, session, now),
		admin
			? readRequestReport(platform?.env, locals.db, enrollment!, now)
			: Promise.resolve({ report: null, unreadable: false }),
		getPeople(locals.db)
	]);

	return {
		/** Whose trail the breadcrumbs follow, as on the request's page. */
		viewer: !opener!.staff ? ('teacher' as const) : admin ? ('admin' as const) : ('staff' as const),
		person: {
			cid: enrollment!.cid,
			name: people.get(enrollment!.cid)?.name ?? enrollment!.submittedName
		},
		request: {
			key: params.key,
			course: enrollment!.course,
			courseName: findCourse(enrollment!.course)?.name ?? enrollment!.course
		},
		/** Lesson plans: null for a student without gradesheets. */
		plans,
		/** A training admin's: averages, reasons and times for this request; null before a lesson counts. */
		report,
		/** A training admin's: the report's edition can't be read, so none is shown. */
		reportUnreadable
	};
};
