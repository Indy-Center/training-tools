import { error, fail } from '@sveltejs/kit';
import { shownLines } from '$lib/db/schema/gradesheets';
import { getEnrollment } from '$lib/server/enrollments';
import { requireSession } from '$lib/server/guards';
import { movesWaitingOn, stopCardMoves } from '$lib/server/lessons/card-moves';
import { CORRECTION_STALE, gradesheetActions } from '$lib/server/lessons/corrections';
import { filedLessons, getGradesheet, gradesheetReader } from '$lib/server/lessons/gradesheets';
import { tellGradesheetVoided } from '$lib/server/lessons/told';
import { deleteVoidedRecord, vatusaDeleteState } from '$lib/server/lessons/vatusa-delete';
import { vatusaStanding } from '$lib/server/lessons/vatusa-filing';
import { vatusaCorrectionState } from '$lib/server/lessons/vatusa-update';
import { checkVoid, saveVoid, voidAccess } from '$lib/server/lessons/voiding';
import { gradesheetTrail } from '$lib/server/lessons/gradesheet-trail';
import {
	leftCourse,
	noLongerMetBy,
	rejudgedNothing,
	rejudgeRequest
} from '$lib/server/lessons/rejudging';
import { recordsSettings } from '$lib/server/vatusa-records';
import { getPeople } from '$lib/server/roster';
import { mayOpenStudentPage } from '$lib/server/student-page';
import { mayOpenRequestPage } from '$lib/server/enrollments/student-actions';
import { enrollmentPagePath } from '$lib/card-page';
import type { Actions, PageServerLoad } from './$types';

/**
 * One gradesheet, as it was filed: for its student, a teacher on its course
 * (Training, Teacher, or Teacher and Evaluator), and a training admin
 * (`gradesheetReader`). Anyone else gets the
 * 404 an unknown id gets. Everything shown is the gradesheet's own copy;
 * nothing is read from the CMS.
 *
 * Staff (`reader.staff`: training admins, 0056) also get the VATUSA row:
 * where the gradesheet stands there (`vatusaStanding`, or for a voided one
 * `vatusaDeleteState`), which neither its student nor a teacher is sent.
 *
 * A voided gradesheet stays readable: staff are told who voided it, when, what
 * was wrong and why; everyone else only that it doesn't count. One filed for
 * the wrong student is a 404 to its student (`gradesheetReader`).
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
	// The student's name opens the request's page for a reader who may open it.
	const requestPage =
		!reader.own && request && (await mayOpenRequestPage(db, session, request))
			? enrollmentPagePath(sheet.cid, request.jiraIssueKey!)
			: null;

	return {
		crumbs: await gradesheetTrail(db, session, sheet),
		own: reader.own,
		/** What this reader may do here: each button of the page's header is one of these. */
		actions,
		/** The revision a void is made from; only an admin who may void is sent it. */
		revision: actions.void ? sheet.revision : null,
		/**
		 * What the void dialog warns of: each later lesson voiding this would make
		 * Incomplete, and the task it would leave met nowhere. Only an admin who
		 * may void is sent it.
		 */
		noLongerMet:
			actions.void && request && !leftCourse(sheet, request)
				? await noLongerMetBy(db, request, { voided: sheet.id }, filed)
				: [],
		/**
		 * Voided: staff are told who, when, what was wrong and why; anyone else
		 * only that it doesn't count. Null when it isn't voided.
		 */
		voided: !sheet.voidedAt
			? null
			: reader.staff
				? {
						staff: true as const,
						by: people.get(sheet.voidedByCid ?? '')?.name ?? sheet.voidedByCid,
						at: sheet.voidedAt,
						reason: sheet.voidReason,
						/** Filed for the wrong student, unless its reason already says so. */
						wrongStudent:
							sheet.voidWrongStudent === true &&
							!sheet.voidReason?.toLowerCase().includes('filed for the wrong student')
					}
				: { staff: false as const },
		/** Just saved from Correct. */
		justCorrected: url.searchParams.has('corrected'),
		/** The correction also dropped the card move waiting on a pass it took away. */
		cardStopped: url.searchParams.has('corrected') && url.searchParams.has('cardStopped'),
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
			/** The request's page, or else the controller's, for a reader who may open it. */
			href: requestPage ?? (studentPage ? `/students/${sheet.cid}` : null)
		},
		teacher: people.get(sheet.teacherCid)?.name ?? sheet.teacherCid,
		/** Whether VATUSA holds a record of it, which a void deletes. */
		onVatusa: sheet.vatusaRecordId !== null,
		/** Where it stands with VATUSA: for staff alone. */
		vatusa: !reader.staff
			? null
			: sheet.voidedAt
				? vatusaDeleteState(sheet)
				: vatusaStanding(sheet),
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
			lines: shownLines(sheet.lines).map(({ number, name, required, mark, reason, comment }) => ({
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

export const actions: Actions = {
	/**
	 * Void the gradesheet (a training admin; anyone else is refused with a 403),
	 * from the revision the page was opened at: a 400 when what was wrong or
	 * why is missing, a 409 with the stale message when it was corrected or
	 * voided since. Saving marks it, recalculates what the request has passed
	 * and each lesson's result, and leaves the next lesson and the card alone;
	 * its record on VATUSA is then deleted at once (the 10-minute job tries
	 * again while that fails, never in test mode), and its student (unless
	 * filed for the wrong student) and its teacher are told.
	 */
	void: async ({ locals, params, request, platform }) => {
		const session = requireSession(locals);
		const { db } = locals;
		const access = voidAccess(session);
		if (!access.ok) return fail(access.status, { error: access.message });

		const sheet = await getGradesheet(db, params.id);
		if (!sheet) error(404, 'Not found');
		const enrollment = await getEnrollment(db, sheet.enrollmentId);
		if (!enrollment) error(404, 'Not found');

		const form = await request.formData();
		const text = (name: string) => {
			const value = form.get(name);
			return typeof value === 'string' ? value : '';
		};
		if (sheet.voidedAt || Number(text('revision')) !== sheet.revision) {
			return fail(409, { error: CORRECTION_STALE });
		}
		const answers = { what: text('what'), why: text('why') };
		const checked = checkVoid(answers);
		if (!checked.ok) return fail(400, { errors: checked.errors, values: answers });

		const now = new Date();
		// A gradesheet of a course the request has left is voided alone: nothing is judged again.
		const left = leftCourse(sheet, enrollment);
		const next = left
			? rejudgedNothing(enrollment)
			: await rejudgeRequest(db, enrollment, { voided: sheet.id });

		// A card move waiting on a pass this void takes away is dropped.
		const stopping = await movesWaitingOn(db, sheet.enrollmentId, next.lost);
		const saved = await saveVoid(
			db,
			{
				id: sheet.id,
				revision: sheet.revision,
				byCid: session.user.cid,
				wrongStudent: checked.wrongStudent,
				reason: checked.reason,
				lessonPasses: next.passes,
				enrollmentRevision: left ? null : enrollment.revision,
				results: next.changed,
				shown: next.shown,
				vatusaLive: recordsSettings(platform?.env).mode === 'live'
			},
			now
		);
		if (!saved.saved) return fail(409, { error: CORRECTION_STALE });

		await stopCardMoves(db, stopping, now);
		const voided = (await getGradesheet(db, sheet.id)) ?? sheet;
		await deleteVoidedRecord(db, platform?.env, sheet.id, now).catch((err) =>
			console.error('[training-tools] deleting a voided gradesheet’s record failed', err)
		);
		await tellGradesheetVoided(db, platform?.env, voided, enrollment, session.user.cid);

		return {
			voided: {
				planCode: sheet.planCode,
				noLongerPassed: next.lost.includes(sheet.lessonPlanId),
				cardStopped: stopping.length > 0
			}
		};
	}
};
