import { redirect } from '@sveltejs/kit';
import { canManageTeachers } from '$lib/utils/permissions';
import { requireSession } from '$lib/server/guards';
import { getPeople } from '$lib/server/roster';
import {
	getAssignedEnrollments,
	getCurrentQualifications,
	readActiveTeacher,
	requestReads,
	studentRows
} from '$lib/server/teachers';
import { ownEdition, ownLessons } from '$lib/server/enrollments/own-request';
import {
	listedShares,
	teacherActions,
	teacherOffers,
	listsAnother
} from '$lib/server/enrollments/student-actions';
import { teacherDrafts } from '$lib/server/lessons/drafts';
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Actions, PageServerLoad } from './$types';

/**
 * Teach another student: the gradesheet students a teacher may teach a lesson
 * who are not their own, and those at Needs CATP they may open
 * (`listsAnother()`), each with what the
 * student-actions module offers them (`teacherOffers()`). The search is the
 * page's own, over this list.
 *
 * For teachers on the roster, as `/teach` is; anyone else goes where `/teach`
 * sends them.
 */
export const load: PageServerLoad = async ({ locals, platform }) => {
	const session = requireSession(locals);
	const { teacher } = await readActiveTeacher(
		locals.db,
		requestReads({ locals, platform }),
		session.user.cid
	);
	if (!teacher) redirect(303, canManageTeachers(session.roles) ? '/teachers' : '/');

	const [enrollments, people, qualifications, drafts, sharesOf] = await Promise.all([
		getAssignedEnrollments(locals.db),
		getPeople(locals.db),
		getCurrentQualifications(locals.db, teacher.cid),
		teacherDrafts(locals.db, teacher.cid),
		listedShares(locals.db)
	]);
	const levels = new Map<string, (typeof qualifications)[number]['level']>(
		qualifications.map((row) => [row.code, row.level])
	);
	const draftFor = new Map(drafts.map((draft) => [draft.enrollmentId, draft]));
	const listed = enrollments.filter((enrollment) => listsAnother(enrollment, teacher, levels));
	const byId = new Map(listed.map((enrollment) => [enrollment.id, enrollment]));

	const now = new Date();
	/** The next lesson the student sees, at In Training: a Rating Exam row needs none. */
	async function nextFor(enrollment: Enrollment) {
		if (enrollment.status !== 'in-training') return { next: null, unreadable: false };
		const read = await ownEdition(platform?.env, locals.db, enrollment, now);
		const lessons = await ownLessons(locals.db, enrollment, read);
		return {
			next: lessons.next ? { code: lessons.next.code, title: lessons.next.title } : null,
			unreadable: lessons.unreadable
		};
	}

	const rows = studentRows(listed, people).sort((a, b) => a.name.localeCompare(b.name));
	return {
		students: await Promise.all(
			rows.map(async (row) => {
				const enrollment = byId.get(row.enrollmentId)!;
				const [offer, next] = await Promise.all([
					teacherOffers(
						enrollment,
						teacher,
						levels,
						sharesOf(enrollment),
						draftFor.get(enrollment.id) ?? null
					),
					nextFor(enrollment)
				]);
				return { ...row, taughtBy: enrollment.teacher, ...next, offer };
			})
		)
	};
};

export const actions: Actions = {
	/** Each row's actions, from the student-actions module: Claim, Passed and Not passed among them. */
	...teacherActions
};
