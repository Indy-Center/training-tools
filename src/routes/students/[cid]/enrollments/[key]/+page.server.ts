import { error, fail } from '@sveltejs/kit';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireRole, requireSession } from '$lib/server/guards';
import { readEnrollmentPage } from '$lib/server/enrollment-page';
import { getEnrollmentByIssueKey } from '$lib/server/enrollments/card-page';
import { cardEditInput, editCard } from '$lib/server/enrollments/edit-card';
import {
	availabilityActions,
	openRequestPage,
	sessionMayEditAvailability,
	staffActions,
	staffMayRelease,
	teacherActions
} from '$lib/server/enrollments/student-actions';
import { ADMIN_REMOVAL_REASON_CHOICES } from '$lib/server/jira/fields';
import { INITIALS_UNAVAILABLE, readTeachers, requestReads } from '$lib/server/teachers';
import { displayName } from '$lib/user';
import type { Actions, PageServerLoad } from './$types';

/**
 * One request for training, by its TRK key, under the controller who made it:
 * the request, where its training stands and its training records. Its lesson
 * plans and report are on its report page (`./report`).
 *
 * Staff who manage students (`training:students:manage`, or a training admin)
 * get its card read live from Jira and staff's actions; a training admin also
 * Enrollment details and other facilities' records. A teacher who may open it
 * (`teacherOnRequest()` in the student-actions module) gets `/teach`'s actions
 * for the student instead. Who may open it is `openRequestPage()`'s, as for
 * the report page; anyone else, and a key that isn't this controller's
 * request, is a 404. Checked here
 * and in every action:
 * `handle` only checks for a session, and a form action runs before any load.
 */
export const load: PageServerLoad = async ({ locals, params, platform }) => {
	const session = requireSession(locals);
	const reads = requestReads({ locals, platform });
	const now = new Date();
	const missing = () => error(404, `No enrollment in the app for ${params.key}.`);

	const enrollment = await getEnrollmentByIssueKey(locals.db, params.key);
	if (!enrollment || enrollment.cid !== params.cid) missing();

	// The report's gate is this one too: `openRequestPage()`.
	const opener = await openRequestPage(platform?.env, locals.db, reads, session, enrollment!, now);
	if (!opener) missing();
	// Staff who manage students get staff's page, even if they also teach the student.
	const { staff, teacher } = opener!;

	const admin = staff && isTrainingAdmin(session.roles);
	const data = await readEnrollmentPage(
		locals.db,
		platform?.env,
		reads,
		enrollment!,
		!staff ? 'teacher' : admin ? 'admin' : 'staff',
		session,
		now
	);

	return {
		...data,
		/** Training's Passed, linking to the request's report page; null without lesson plans read. */
		progress: data.progress && {
			...data.progress,
			href: `/students/${params.cid}/enrollments/${params.key}/report`
		},
		/** `/teach`'s actions for this student, as their row offers them; null for an admin. */
		offer: teacher?.offer ?? null,
		/** Release this exam in staff's menu: a training admin's, or the examiner's (a teacher's is in `offer`). */
		release: staff ? await staffMayRelease(locals.db, reads, session, enrollment!) : false,
		/**
		 * Edit availability and contact: a training admin's, and the assigned
		 * teacher's, staff who manage students among them; never in the menu.
		 */
		mayEditAvailability: staff
			? await sessionMayEditAvailability(locals.db, reads, session, enrollment!)
			: (teacher?.editsAvailability ?? false),
		choices: teacher?.choices ?? [],
		nextCode: teacher?.nextCode ?? null,
		// Remove's reasons, and Enrollment details' on a move to Removed: the four
		// staff may choose, as on `/waitlist`.
		removalReasons: staff ? ADMIN_REMOVAL_REASON_CHOICES : []
	};
};

/**
 * The header's actions. Staff's: `/waitlist`'s for the request, each posting
 * its `id` and checking the role itself; and Enrollment details' save,
 * `edit`. A teacher's: `/teach`'s, each asking the step's own rule
 * (`teacherActions`). Availability and contact are saved by the Training
 * panel's dialog (`availabilityActions`), not the menu: staff's
 * `editAvailability` is `/waitlist`'s alone.
 */
const { editAvailability: _menuEditAvailability, ...menuActions } = staffActions;

export const actions: Actions = {
	...menuActions,
	...teacherActions,
	...availabilityActions,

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
