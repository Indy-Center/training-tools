import { fail, type RequestEvent } from '@sveltejs/kit';
import { formatDate } from '$lib/format';
import { canManageStudents } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import { getEnrollment } from '$lib/server/enrollments';
import { courseName } from '$lib/courses';
import { keepsWrittenCourse } from '$lib/course-change';
import {
	assignTeacher,
	assignVatusaCourse,
	changeCourse,
	changeTeacher,
	completeVatusaCourse,
	removeStudent,
	withdrawStudent
} from '$lib/server/enrollments/waitlist';
import {
	keepRequestInLine,
	stopKeepingRequestInLine,
	type AdminActionResult
} from '$lib/server/enrollments/roster-admin';
import { availabilitySaved, saveAvailability } from '$lib/server/enrollments/availability';
import { adminRemovalReason } from '$lib/server/jira/fields';
import { INITIALS_UNAVAILABLE, readTeachers, requestReads } from '$lib/server/teachers';
import type { Enrollment } from '$lib/db/schema/enrollments';
import { isAtAudit } from '$lib/own-standing';
import { AT_AUDIT, staffRefusal, type StaffAction } from '$lib/staff-actions';
import { displayName } from '$lib/user';

/**
 * Staff's actions on one open request, as `/waitlist` offers them on each row
 * and a request's own page in its header. Each posts the request's `id`, and
 * checks `training:students:manage` itself: a form action runs before any load.
 * Then the request's stage, by `staffRefusal()` (`$lib/staff-actions`): at
 * Audit every one is refused with a 409 (decisions/0050). Spread into
 * `staffActions` in `student-actions.ts`, which pages use.
 * Answers are `{ sheetDone }`, or a failure with `{ sheetError }`.
 */

type Event = Pick<RequestEvent, 'locals' | 'request' | 'platform'>;

/**
 * Who is acting, by CID and name, and the request id the form sent. The
 * Left the roster actions take the id as it is: a removed request is not on
 * the sheet, so they look it up themselves.
 */
export async function acting(event: Pick<RequestEvent, 'locals' | 'request'>) {
	const session = requireRole(event.locals, canManageStudents);
	const form = await event.request.formData();
	const id = form.get('id');
	return {
		admin: { cid: session.user.cid, name: displayName(session.user) },
		form,
		id: typeof id === 'string' ? id : ''
	};
}

export type ActingOnSheet =
	| { refused: { status: 404 | 409; message: string } }
	| { refused: null; by: string; byCid: string; form: FormData; enrollment: Enrollment };

/**
 * `acting()`, and the request it names, while its stage allows `action`
 * (`staffRefusal()`): at Audit, closed, or at a stage the action isn't for,
 * `refused` says why, before anything is written.
 */
export async function actingOnSheet(
	event: Pick<RequestEvent, 'locals' | 'request'>,
	action: StaffAction
): Promise<ActingOnSheet> {
	const { admin, form, id } = await acting(event);
	const enrollment = id ? ((await getEnrollment(event.locals.db, id)) ?? null) : null;
	const refused = staffRefusal(action, enrollment);
	if (refused || !enrollment) return { refused: refused ?? { status: 404, message: GONE } };
	return { refused: null, by: admin.name, byCid: admin.cid, form, enrollment };
}

/** A refusal in the sheet's banner. */
export const refuse = (refused: { status: number; message: string }) =>
	fail(refused.status, { sheetError: refused.message });

/** A Left the roster action's answer, in the sheet's banners. */
export function answer(result: AdminActionResult) {
	return result.ok
		? { sheetDone: result.message }
		: fail(result.status, { sheetError: result.message });
}

export const GONE = 'That request is no longer open. Reload the page.';

/**
 * True while identity can't be asked for some teacher's initials. Giving a
 * student a teacher then waits: the card takes the teacher's initials, and a
 * CID must not be written where a pair belongs.
 */
async function initialsUnread(event: Pick<RequestEvent, 'locals' | 'platform'>) {
	return (await readTeachers(event.locals.db, requestReads(event))).failed.length > 0;
}

const unreadable = () => fail(503, { sheetError: INITIALS_UNAVAILABLE });

/**
 * Whether the request is at Audit, where keeping it in line is refused like
 * every other action. Anything else about it is roster-admin's to judge.
 */
async function atAudit(event: Pick<RequestEvent, 'locals'>, id: string) {
	const request = id ? await getEnrollment(event.locals.db, id) : null;
	return request ? isAtAudit(request) : false;
}

export const requestActions = {
	/** Assign the VATUSA written course, and date the card. */
	assignVatusa: async (event: Event) => {
		const acted = await actingOnSheet(event, 'assignVatusa');
		if (acted.refused) return refuse(acted.refused);
		const { by, enrollment } = acted;

		const result = await assignVatusaCourse(event.locals.db, event.platform?.env, enrollment, by);
		if (!result.ok) return fail(502, { sheetError: result.message });

		if (result.alreadyPassed) {
			return {
				sheetDone: `${enrollment.submittedName} has already passed this VATUSA exam, on ${formatDate(result.alreadyPassed, 'long')}. Nothing was assigned, and the course is marked as completed.`,
				sheetNote: null
			};
		}

		return {
			sheetDone: `VATUSA course marked as assigned for ${enrollment.submittedName}.`,
			sheetNote: result.byHand ?? null
		};
	},

	/** Date the card as having passed it, when the transcript check has not. */
	completeVatusa: async (event: Event) => {
		const acted = await actingOnSheet(event, 'completeVatusa');
		if (acted.refused) return refuse(acted.refused);
		const { by, enrollment } = acted;

		const result = await completeVatusaCourse(event.locals.db, event.platform?.env, enrollment, by);
		if (!result.ok) return fail(502, { sheetError: result.message });

		return { sheetDone: `VATUSA course marked as completed for ${enrollment.submittedName}.` };
	},

	/** Give them a teacher: the card moves to In Training. */
	assignTeacher: async (event: Event) => {
		const acted = await actingOnSheet(event, 'assignTeacher');
		if (acted.refused) return refuse(acted.refused);
		if (await initialsUnread(event)) return unreadable();
		const { by, form, enrollment } = acted;

		const teacher = form.get('teacher');
		if (typeof teacher !== 'string' || !teacher) {
			return fail(400, { sheetError: 'Choose a teacher.' });
		}

		const result = await assignTeacher(
			event.locals.db,
			event.platform?.env,
			enrollment,
			teacher,
			by,
			requestReads(event)
		);
		if (!result.ok) return fail(502, { sheetError: result.message });

		return { sheetDone: `Teacher assigned for ${enrollment.submittedName}.` };
	},

	/** Move someone who is already in training to a different teacher. */
	changeTeacher: async (event: Event) => {
		const acted = await actingOnSheet(event, 'changeTeacher');
		if (acted.refused) return refuse(acted.refused);
		if (await initialsUnread(event)) return unreadable();
		const { by, form, enrollment } = acted;

		const teacher = form.get('teacher');
		if (typeof teacher !== 'string' || !teacher) {
			return fail(400, { sheetError: 'Choose a teacher.' });
		}

		const result = await changeTeacher(
			event.locals.db,
			event.platform?.env,
			enrollment,
			teacher,
			by,
			requestReads(event)
		);
		if (!result.ok) return fail(502, { sheetError: result.message });

		return { sheetDone: `Teacher changed for ${enrollment.submittedName}.` };
	},

	/** Move a student on the waitlist to another course: they keep their place. */
	changeCourse: async (event: Event) => {
		const acted = await actingOnSheet(event, 'changeCourse');
		if (acted.refused) return refuse(acted.refused);
		const { by, form, enrollment } = acted;

		const course = form.get('course');
		const result = await changeCourse(
			event.locals.db,
			event.platform?.env,
			enrollment,
			typeof course === 'string' ? course : '',
			by,
			new Date()
		);
		if (!result.ok) return fail(result.status ?? 502, { sheetError: result.message });

		const name = courseName(String(course));
		const cleared = !keepsWrittenCourse(enrollment.course, String(course));
		return {
			sheetDone: `${enrollment.submittedName} is now waiting for ${name}.${
				cleared && (enrollment.vatusaAssignedOn || enrollment.vatusaCompletedOn)
					? ' Any written-course dates are cleared.'
					: ''
			}`
		};
	},

	/**
	 * Staff end the request, with a reason: the card moves to Removed. Roster
	 * removal is the roster-removal pass's alone, so it is refused here.
	 */
	removeStudent: async (event: Event) => {
		const acted = await actingOnSheet(event, 'removeStudent');
		if (acted.refused) return refuse(acted.refused);
		const { by, form, enrollment } = acted;

		const reason = adminRemovalReason(form.get('reason'));
		if (!reason) {
			return fail(400, {
				sheetError: `Pick a reason for removing ${enrollment.submittedName}.`
			});
		}

		const result = await removeStudent(
			event.locals.db,
			event.platform?.env,
			enrollment,
			reason,
			by
		);
		if (!result.ok) return fail(502, { sheetError: result.message });

		return { sheetDone: `${enrollment.submittedName} removed.` };
	},

	/** The student is giving it up, recorded by staff: the card moves to Withdrawn. */
	withdrawStudent: async (event: Event) => {
		const acted = await actingOnSheet(event, 'withdrawStudent');
		if (acted.refused) return refuse(acted.refused);
		const { by, enrollment } = acted;

		const result = await withdrawStudent(event.locals.db, event.platform?.env, enrollment, by);
		if (!result.ok) return fail(502, { sheetError: result.message });

		return { sheetDone: `${enrollment.submittedName} withdrawn.` };
	},

	/** Change when the student can train; the card is written first and the teacher told. */
	editAvailability: async (event: Event) => {
		const acted = await actingOnSheet(event, 'editAvailability');
		if (acted.refused) {
			return fail(acted.refused.status, { availabilityError: acted.refused.message });
		}
		const { by, byCid, form, enrollment } = acted;

		const result = await saveAvailability(
			event.locals.db,
			event.platform?.env,
			enrollment,
			form.get('availability'),
			{ kind: 'admin', name: by, cid: byCid },
			requestReads(event)
		);
		if (!result.ok) return fail(result.status, { availabilityError: result.message });

		return {
			sheetDone: availabilitySaved(enrollment.submittedName, result.told)
		};
	},

	/** Exempt it from roster removal while the student is away. */
	keepInLine: async (event: Event) => {
		const { admin, id } = await acting(event);
		if (await atAudit(event, id)) return refuse({ status: 409, message: AT_AUDIT });
		return answer(await keepRequestInLine(event.locals.db, id, admin, new Date()));
	},

	/** Lift the exemption: the next pass removes it if the 24 hours have passed. */
	stopKeepingInLine: async (event: Event) => {
		const { id } = await acting(event);
		if (await atAudit(event, id)) return refuse({ status: 409, message: AT_AUDIT });
		return answer(await stopKeepingRequestInLine(event.locals.db, id, new Date()));
	}
};
