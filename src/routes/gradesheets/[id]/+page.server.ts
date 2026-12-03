import { error } from '@sveltejs/kit';
import { getEnrollment } from '$lib/server/enrollments';
import { requireSession } from '$lib/server/guards';
import { gradesheetActions } from '$lib/server/lessons/corrections';
import { filedLessons, getGradesheet, gradesheetReader } from '$lib/server/lessons/gradesheets';
import { vatusaStanding } from '$lib/server/lessons/vatusa-filing';
import { vatusaCorrectionState } from '$lib/server/lessons/vatusa-update';
import { getPeople } from '$lib/server/roster';
import { mayOpenStudentPage } from '$lib/server/student-page';
import type { PageServerLoad } from './$types';

/**
 * One gradesheet, as it was filed: for its student, a teacher who may teach
 * its course, and a training admin (`gradesheetReader`). Anyone else gets the
 * 404 an unknown id gets. Everything shown is the gradesheet's own copy;
 * nothing is read from the CMS.
 *
 * Staff (`reader.staff`: whoever manages students) also get the VATUSA row:
 * where the gradesheet stands there (`vatusaStanding`), which neither its
 * student nor a teacher who isn't staff is sent.
 */
export const load: PageServerLoad = async ({ locals, params, url }) => {
	const session = requireSession(locals);
	const { db } = locals;
	const sheet = await getGradesheet(db, params.id);
	const reader = sheet ? await gradesheetReader(db, session, sheet) : null;
	if (!sheet || !reader) error(404, 'Not found');

	const [people, filed, request, studentPage, actions] = await Promise.all([
		getPeople(db),
		filedLessons(db, sheet.enrollmentId),
		getEnrollment(db, sheet.enrollmentId),
		reader.own ? false : mayOpenStudentPage(db, session, sheet.cid),
		gradesheetActions(db, session, sheet)
	]);

	return {
		own: reader.own,
		/** What this reader may do here: each button of the page's header is one of these. */
		actions,
		/** Just saved from Correct. */
		justCorrected: url.searchParams.has('corrected'),
		/** Who last corrected it and when: staff alone. */
		corrected:
			reader.staff && sheet.correctedByCid && sheet.correctedAt
				? {
						by: people.get(sheet.correctedByCid)?.name ?? sheet.correctedByCid,
						at: sheet.correctedAt
					}
				: null,
		/** Where its correction stands with VATUSA: staff alone. */
		correction: reader.staff ? vatusaCorrectionState(sheet) : null,
		student: {
			cid: sheet.cid,
			name: people.get(sheet.cid)?.name ?? request?.submittedName ?? sheet.cid,
			/** Their page, for a reader who may open it. */
			href: studentPage ? `/students/${sheet.cid}` : null
		},
		teacher: people.get(sheet.teacherCid)?.name ?? sheet.teacherCid,
		/** Where it stands with VATUSA: for staff alone. */
		vatusa: reader.staff ? vatusaStanding(sheet) : null,
		sheet: {
			id: sheet.id,
			planCode: sheet.planCode,
			planTitle: sheet.planTitle,
			/** The edition the lesson was taught on; null on a gradesheet that copied none. */
			editionNumber: sheet.editionNumber,
			result: sheet.result,
			/** Whether an earlier lesson was filed for this plan on the same request. */
			repeat: filed.some(
				(lesson) =>
					lesson.id !== sheet.id &&
					lesson.planId === sheet.lessonPlanId &&
					lesson.startedAt.getTime() < sheet.startedAt.getTime()
			),
			next: sheet.nextPlanCode
				? { code: sheet.nextPlanCode, title: sheet.nextPlanTitle ?? '' }
				: null,
			startedAt: sheet.startedAt,
			durationMinutes: sheet.durationMinutes,
			location: sheet.location,
			position: sheet.position,
			scenarioName: sheet.scenarioName,
			difficulty: sheet.difficulty,
			generalComments: sheet.generalComments,
			outline: sheet.outline,
			lines: sheet.lines.map(({ number, name, required, mark, reason, comment }) => ({
				number,
				name,
				required,
				mark,
				reason,
				comment
			})),
			minimumPosition: sheet.minimum?.position ?? null,
			scale: sheet.scale
		}
	};
};
