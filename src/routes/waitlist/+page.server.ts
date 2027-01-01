import { canManageStudents } from '$lib/utils/permissions';
import { requireSession } from '$lib/server/guards';
import { getWaitlistPosition, getWaitlistStats } from '$lib/server/enrollments';
import { getOwnStanding } from '$lib/server/enrollments/own-standing';
import { getLeftTheRoster, getWaitlistSheet } from '$lib/server/enrollments/waitlist';
import { closeRequestForGood, restoreRequestNow } from '$lib/server/enrollments/roster-admin';
import { acting, answer } from '$lib/server/enrollments/request-actions';
import { staffActions, staffLessons, staffPlacing } from '$lib/server/enrollments/student-actions';
import { ADMIN_REMOVAL_REASON_CHOICES } from '$lib/server/jira/fields';
import { requestReads } from '$lib/server/teachers';
import type { Actions, PageServerLoad } from './$types';

/**
 * The waitlist: one page for two audiences.
 *
 * - **Any signed-in VATSIM member** gets the counts per course, and their own
 *   place if they are waiting. `hooks.server.ts` has already proved a session.
 * - **`training:students:manage`** (which `training:admin` covers) also gets
 *   the staff sheet: everyone waiting, by name, with the VATUSA written course
 *   each needs and the teacher to give them.
 *
 * The sheet's rows are **loaded only for that role**, not merely hidden: this
 * page is open to every member, and the rows name people and carry what they
 * told us about their availability. `page.server.test.ts` pins it. Each action
 * checks the role again, because a form action runs before any load.
 *
 * Someone on the waitlist can hold the role too; they get both, their own
 * place first.
 */
export const load: PageServerLoad = async ({ locals, platform }) => {
	const session = requireSession(locals);
	const env: Partial<Env> | undefined = platform?.env;
	const reads = requestReads({ locals, platform });
	const now = new Date();

	const [courses, { open: enrollment }] = await Promise.all([
		getWaitlistStats(locals.db),
		getOwnStanding(locals)
	]);

	return {
		courses,
		mine:
			enrollment?.status === 'waitlist'
				? {
						course: enrollment.course,
						notification: enrollment.notificationPreference,
						...(await getWaitlistPosition(locals.db, enrollment))
					}
				: null,
		sheet: canManageStudents(session.roles)
			? {
					// A gradesheet student in training shows their lesson, from the module.
					// Place's choices are read for each row it is offered on, as the request page reads them.
					rows: await getWaitlistSheet(locals.db, reads, async (enrollment) => ({
						...(await staffLessons(env, locals.db, enrollment, now)),
						place: await staffPlacing(env, locals.db, enrollment, now)
					})),
					leftTheRoster: await getLeftTheRoster(locals.db, reads),
					// Whether VATUSA can be asked to assign a course, or only the card dated.
					vatusaKeySet: Boolean(env?.VATUSA_API_KEY?.trim()),
					// Remove's reasons: the four an admin may choose.
					removalReasons: ADMIN_REMOVAL_REASON_CHOICES
				}
			: null
	};
};

export const actions: Actions = {
	/**
	 * Named, like every action in this app — a `default` beside a named action
	 * breaks every POST to the route. `actions.test.ts` pins it.
	 *
	 * Each row's actions, from the student-actions module and shared with a
	 * request's own page: the VATUSA course, the teacher, the next lesson,
	 * withdrawing, removing and keeping in line. Each refuses at Audit.
	 */
	...staffActions,

	/*
	 * Left the roster: a request a roster removal took off, or one whose student
	 * is off the home roster and not yet removed. See
	 * decisions/0037-roster-removal-and-restore.md
	 */

	/** Put it back where it was now, even if the student is still away. */
	restoreNow: async (event) => {
		const { admin, id } = await acting(event);
		return answer(
			await restoreRequestNow(event.locals.db, event.platform?.env, id, admin, new Date())
		);
	},

	/** End its restore window: the student enrolls again at the back. */
	closeForGood: async (event) => {
		const { admin, id } = await acting(event);
		return answer(
			await closeRequestForGood(event.locals.db, event.platform?.env, id, admin, new Date())
		);
	}
};
