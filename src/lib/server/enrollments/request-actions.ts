import { fail, type RequestEvent } from '@sveltejs/kit';
import { formatDate } from '$lib/format';
import { canManageStudents } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import { getEnrollment } from '$lib/server/enrollments';
import {
	assignTeacher,
	assignVatusaCourse,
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
import { SHEET_STATUSES } from '$lib/waitlist';
import { displayName } from '$lib/user';

/**
 * Staff's actions on one open request, as `/waitlist` offers them on each row
 * and a request's own page in its header. Each posts the request's `id`, and
 * checks `training:students:manage` itself: a form action runs before any load.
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

/** `acting()`, and the request it names, while the sheet still lists it. */
async function actingOnSheet(event: Pick<RequestEvent, 'locals' | 'request'>) {
	const { admin, form, id } = await acting(event);
	const enrollment = id ? await getEnrollment(event.locals.db, id) : null;
	return {
		by: admin.name,
		form,
		enrollment:
			enrollment && (SHEET_STATUSES as readonly string[]).includes(enrollment.status)
				? enrollment
				: null
	};
}

/** A Left the roster action's answer, in the sheet's banners. */
export function answer(result: AdminActionResult) {
	return result.ok
		? { sheetDone: result.message }
		: fail(result.status, { sheetError: result.message });
}

const GONE = 'That request is no longer open. Reload the page.';

/**
 * True while identity can't be asked for some teacher's initials. Giving a
 * student a teacher then waits: the card takes the teacher's initials, and a
 * CID must not be written where a pair belongs.
 */
async function initialsUnread(event: Pick<RequestEvent, 'locals' | 'platform'>) {
	return (await readTeachers(event.locals.db, requestReads(event))).failed.length > 0;
}

const unreadable = () => fail(503, { sheetError: INITIALS_UNAVAILABLE });

export const requestActions = {
	/** Assign the VATUSA written course, and date the card. */
	assignVatusa: async (event: Event) => {
		const { by, enrollment } = await actingOnSheet(event);
		if (!enrollment) return fail(404, { sheetError: GONE });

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
		const { by, enrollment } = await actingOnSheet(event);
		if (!enrollment) return fail(404, { sheetError: GONE });

		const result = await completeVatusaCourse(event.locals.db, event.platform?.env, enrollment, by);
		if (!result.ok) return fail(502, { sheetError: result.message });

		return { sheetDone: `VATUSA course marked as completed for ${enrollment.submittedName}.` };
	},

	/** Give them a teacher: the card moves to In Training. */
	assignTeacher: async (event: Event) => {
		const { by, form, enrollment } = await actingOnSheet(event);
		if (await initialsUnread(event)) return unreadable();
		if (!enrollment) return fail(404, { sheetError: GONE });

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
		const { by, form, enrollment } = await actingOnSheet(event);
		if (await initialsUnread(event)) return unreadable();
		if (!enrollment) return fail(404, { sheetError: GONE });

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

	/**
	 * Staff end the request, with a reason: the card moves to Removed. Roster
	 * removal is the roster-removal pass's alone, so it is refused here.
	 */
	removeStudent: async (event: Event) => {
		const { by, form, enrollment } = await actingOnSheet(event);
		if (!enrollment) return fail(404, { sheetError: GONE });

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
		const { by, enrollment } = await actingOnSheet(event);
		if (!enrollment) return fail(404, { sheetError: GONE });

		const result = await withdrawStudent(event.locals.db, event.platform?.env, enrollment, by);
		if (!result.ok) return fail(502, { sheetError: result.message });

		return { sheetDone: `${enrollment.submittedName} withdrawn.` };
	},

	/** Change when the student can train; the card is written first and the teacher told. */
	editAvailability: async (event: Event) => {
		const { by, form, enrollment } = await actingOnSheet(event);
		if (!enrollment) return fail(404, { availabilityError: GONE });

		const result = await saveAvailability(
			event.locals.db,
			event.platform?.env,
			enrollment,
			form.get('availability'),
			{ kind: 'admin', name: by },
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
		return answer(await keepRequestInLine(event.locals.db, id, admin, new Date()));
	},

	/** Lift the exemption: the next pass removes it if the 24 hours have passed. */
	stopKeepingInLine: async (event: Event) => {
		const { id } = await acting(event);
		return answer(await stopKeepingRequestInLine(event.locals.db, id, new Date()));
	}
};
