import { fail } from '@sveltejs/kit';
import { asc, isNull } from 'drizzle-orm';
import { COURSES, courseName, findCourse, isEnrollableCourseCode } from '$lib/courses';
import { NOTIFICATION_PREFERENCES, type NotificationPreference } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { AVAILABILITY_MAX_LENGTH } from '$lib/enrollment';
import { enrolWarnings } from '$lib/enrol-warnings';
import { canManageStudents } from '$lib/utils/permissions';
import { displayName } from '$lib/user';
import { requireRole } from '$lib/server/guards';
import { getConsolidation } from '$lib/server/consolidation';
import { enrol } from '$lib/server/enrollments/enrol';
import { getStanding } from '$lib/server/enrollments/own-standing';
import { getRosterMember } from '$lib/server/roster';
import type { Database } from '$lib/server/db';
import type { Actions, PageServerLoad } from './$types';

/**
 * Staff enrolling a controller (`training:students:manage`): anyone on the
 * roster, home or visiting, in any course a student can enrol in. The row, the
 * card, the earlier-VATUSA-pass check and the training admins' notice are
 * `enrol()`, the same function `/`'s own action calls.
 *
 * A request open to the student (`ownStanding()`: paused counts, Audit does not)
 * refuses, as the page's load shows when they choose and again on saving.
 * Requirements they would be held to (the course's prerequisites, placement,
 * consolidation hours) only warn.
 */

const PERSON_MISSING = 'Choose a controller.';

/** The open request, and the warnings, for this controller in this course. */
async function readStanding(db: Database, cid: string, course: string | null) {
	const standing = await getStanding(db, cid);
	if (standing.open) {
		const open = standing.open.course;
		return { open: { course: open, name: courseName(open) }, warnings: [] as string[] };
	}
	if (!course || !isEnrollableCourseCode(course)) return { open: null, warnings: [] as string[] };
	const consolidation = await getConsolidation(cid, course);
	return {
		open: null,
		warnings: enrolWarnings({ course, held: standing.heldForNext, consolidation })
	};
}

const nameOf = (member: { firstName: string; lastName: string }, fallback: string) =>
	`${member.firstName} ${member.lastName}`.trim() || fallback;

export const load: PageServerLoad = async ({ locals, url }) => {
	requireRole(locals, canManageStudents);

	const roster = await locals.db
		.select({
			cid: rosterMembersTable.cid,
			firstName: rosterMembersTable.firstName,
			lastName: rosterMembersTable.lastName
		})
		.from(rosterMembersTable)
		.where(isNull(rosterMembersTable.removedAt))
		.orderBy(asc(rosterMembersTable.lastName), asc(rosterMembersTable.firstName));

	const cid = url.searchParams.get('cid');
	const member = cid ? await getRosterMember(locals.db, cid) : null;

	return {
		people: roster.map((m) => ({ cid: m.cid, name: nameOf(m, m.cid) })),
		courses: COURSES.filter((course) => isEnrollableCourseCode(course.code)).map((course) => ({
			code: course.code,
			name: course.name
		})),
		chosen:
			cid && member
				? {
						cid,
						name: nameOf(member, cid),
						...(await readStanding(locals.db, cid, url.searchParams.get('course')))
					}
				: null
	};
};

export const actions: Actions = {
	enroll: async ({ locals, request, platform }) => {
		const session = requireRole(locals, canManageStudents);
		const form = await request.formData();
		const text = (name: string) => {
			const value = form.get(name);
			return typeof value === 'string' ? value.trim() : '';
		};
		const values = {
			cid: text('cid'),
			course: text('course'),
			notificationPreference: text('notificationPreference'),
			availability: text('availability')
		};

		const member = values.cid ? await getRosterMember(locals.db, values.cid) : null;
		const errors: Partial<Record<keyof typeof values, string>> = {};
		if (!values.cid) errors.cid = PERSON_MISSING;
		else if (!member) errors.cid = 'Choose a controller from the roster.';
		if (!isEnrollableCourseCode(values.course)) errors.course = 'Choose a course.';
		if (!(NOTIFICATION_PREFERENCES as readonly string[]).includes(values.notificationPreference)) {
			errors.notificationPreference = 'Choose how training staff should contact them.';
		}
		if (values.availability.length > AVAILABILITY_MAX_LENGTH) {
			errors.availability = `Keep this under ${AVAILABILITY_MAX_LENGTH} characters.`;
		}
		if (Object.keys(errors).length > 0 || !member || !isEnrollableCourseCode(values.course)) {
			return fail(400, { errors, values });
		}

		const name = nameOf(member, member.cid);
		const preference = values.notificationPreference as NotificationPreference;
		const result = await enrol(locals.db, platform, {
			cid: member.cid,
			course: values.course,
			submittedName: name,
			submittedRating: member.ratingShort,
			// Left empty when staff leave it so: the student may fill it on `/`.
			availability: values.availability || null,
			notificationPreference: preference,
			enrolledBy: displayName(session.user)
		});
		if (!result.ok) {
			const conflict: typeof errors = {
				cid: `${name} already has an open request for ${courseName(result.open.course)}.`
			};
			return fail(409, { errors: conflict, values });
		}

		const course = findCourse(values.course)?.name ?? values.course;
		return {
			enrolled: `${name} is on the waitlist for ${course}${preference === 'discord' ? ', and has been told' : ''}.`
		};
	}
};
