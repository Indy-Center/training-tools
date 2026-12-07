import { error, fail, redirect } from '@sveltejs/kit';
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import { textOf } from '$lib/form-text';
import {
	correctionGrades,
	correctedLines,
	checkCorrection,
	correctionPlan,
	gradesFromForm,
	scenarioChosen
} from '$lib/gradesheet-correction';
import { gradesheetRecord, tooLongMessage } from '$lib/gradesheet-ctrs';
import { hm } from '$lib/lesson-draft';
import { positionChoices } from '$lib/lesson-finish';
import { setupPlans, type SetupPlan } from '$lib/lesson-setup';
import { CmsError } from '$lib/server/cms';
import { getCatalogue, getEdition } from '$lib/server/cms/courseware';
import { getEnrollment } from '$lib/server/enrollments';
import { requireSession } from '$lib/server/guards';
import {
	CORRECTION_STALE,
	correctionAccess,
	saveCorrection
} from '$lib/server/lessons/corrections';
import { movesWaitingOn, stopCardMoves } from '$lib/server/lessons/card-moves';
import { lessonNames } from '$lib/no-longer-met';
import { filedLessons, getGradesheet, storedGradesheets } from '$lib/server/lessons/gradesheets';
import { leftCourse, rejudgedNothing, rejudgeRequest } from '$lib/server/lessons/rejudging';
import { tellGradesheetCorrected } from '$lib/server/lessons/told';
import { sendCorrection } from '$lib/server/lessons/vatusa-update';
import { gradesheetTrail } from '$lib/server/lessons/gradesheet-trail';
import { getPeople } from '$lib/server/roster';
import { recordsSettings } from '$lib/server/vatusa-records';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * Correcting a gradesheet (`/gradesheets/[id]/correct`): who may is
 * `correctionAccess`, and every rule is Finish's, over the gradesheet's own
 * copied tasks, scale and minimum (`$lib/gradesheet-correction`); where it was
 * taught, its scenario and difficulty are setup's, over its edition's plan,
 * and never back to the classroom. A member who
 * may not and isn't its teacher gets a 404; its teacher, when it is too late,
 * is sent back to the gradesheet, which says why.
 *
 * Saving recalculates what the request has passed and each lesson's result,
 * leaves its next lesson plan and the card alone, tells the student, and sends
 * the correction to VATUSA at once; the 10-minute job sends it again while
 * that fails (`./vatusa-update`).
 */

/** The positions offered: the catalogue's, as Finish has them, and the one it has. */
async function positionsFor(
	event: Pick<RequestEvent, 'locals' | 'platform'>,
	sheet: Gradesheet,
	now: Date
): Promise<string[]> {
	let positions: string[] = [];
	try {
		const catalogue = await getCatalogue(event.platform?.env, event.locals.db, now);
		positions = positionChoices(catalogue.positions);
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error(
			'[training-tools] the catalogue could not be read for a correction:',
			err.message
		);
		positions = positionChoices([]);
	}
	return positions.includes(sheet.position) ? positions : [sheet.position, ...positions];
}

/**
 * Where the lesson may be said to have been taught, and on which scenario
 * (`correctionPlan()`): from the gradesheet's edition as it is now, since a
 * gradesheet copies neither. `unreadable` when the edition can't be read or
 * no longer has the plan: only what the gradesheet has is offered then.
 */
async function placesFor(
	event: Pick<RequestEvent, 'locals' | 'platform'>,
	sheet: Gradesheet,
	now: Date
): Promise<{ plan: SetupPlan; unreadable: boolean }> {
	let found: SetupPlan | null = null;
	try {
		const edition = await getEdition(event.platform?.env, event.locals.db, sheet.editionId, now);
		found = (edition ? setupPlans(edition) : []).find((p) => p.id === sheet.lessonPlanId) ?? null;
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error('[training-tools] the edition could not be read for a correction:', err.message);
	}
	return { plan: correctionPlan(sheet, found), unreadable: found === null };
}

async function open(event: Pick<RequestEvent, 'locals' | 'params'>) {
	const session = requireSession(event.locals);
	const sheet = await getGradesheet(event.locals.db, event.params.id);
	if (!sheet) error(404, 'Not found');
	const access = await correctionAccess(event.locals.db, session, sheet);
	return { session, sheet, access };
}

export const load: PageServerLoad = async (event) => {
	const { session, sheet, access } = await open(event);
	if (!access.ok) {
		if (access.status === 404) error(404, 'Not found');
		redirect(303, `/gradesheets/${sheet.id}`);
	}
	const { db } = event.locals;
	const request = await getEnrollment(db, sheet.enrollmentId);
	// A course the request has left: corrected alone, so no other lesson to preview against.
	const left = request ? leftCourse(sheet, request) : false;
	const [people, filed, stored, positions, places] = await Promise.all([
		getPeople(db),
		left ? [] : filedLessons(db, sheet.enrollmentId),
		storedGradesheets(db, sheet.enrollmentId),
		positionsFor(event, sheet, new Date()),
		placesFor(event, sheet, new Date())
	]);
	const grades = correctionGrades(sheet.lines);

	return {
		crumbs: await gradesheetTrail(db, session, sheet, { correct: true }),
		sheet: {
			id: sheet.id,
			revision: sheet.revision,
			planCode: sheet.planCode,
			planTitle: sheet.planTitle,
			result: sheet.result,
			lessonPlanId: sheet.lessonPlanId,
			lines: sheet.lines,
			minimum: sheet.minimum,
			scale: sheet.scale,
			startedAt: sheet.startedAt,
			duration: hm(sheet.durationMinutes),
			location: sheet.location,
			scenarioName: sheet.scenarioName,
			difficulty: sheet.difficulty,
			position: sheet.position,
			generalComments: sheet.generalComments
		},
		/** Where it may be taught and on what, the scenario it has, and whether the edition was read. */
		places: { ...places, scenario: scenarioChosen(sheet, places.plan) },
		grades,
		filed,
		/** The request's passes, so the preview judges the lessons as saving does. */
		passes: left ? {} : (request?.lessonPasses ?? {}),
		/** What the warning names the other lessons and their tasks by (`noLongerMet()`). */
		names: lessonNames(stored),
		positions,
		student: {
			cid: sheet.cid,
			name: people.get(sheet.cid)?.name ?? request?.submittedName ?? sheet.cid
		}
	};
};

export const actions: Actions = {
	/**
	 * Save the correction, made from the revision the page was opened at: a 403
	 * with why when it may not be made, a 409 with the stale message when the
	 * gradesheet was changed since, a 400 with what is left to fix or how far
	 * its notes are over what VATUSA holds, and otherwise the gradesheet is
	 * saved and its student told, and VATUSA is sent it.
	 */
	save: async (event) => {
		const { session, sheet, access } = await open(event);
		if (!access.ok) {
			if (access.status === 404) error(404, 'Not found');
			return fail(403, { error: access.message });
		}
		const { db } = event.locals;
		const form = await event.request.formData();
		const text = textOf(form);
		if (Number(text('revision')) !== sheet.revision) return fail(409, { error: CORRECTION_STALE });

		const request = await getEnrollment(db, sheet.enrollmentId);
		if (!request) error(404, 'Not found');
		const now = new Date();
		// A gradesheet of a course the request has left is corrected alone: its result
		// is worked from its own lines, and no other lesson or pass is judged again.
		const left = leftCourse(sheet, request);
		const filed = left ? [] : await filedLessons(db, sheet.enrollmentId);
		const grades = gradesFromForm(sheet, form);
		const check = checkCorrection({
			sheet,
			others: filed,
			passes: left ? {} : (request.lessonPasses ?? {}),
			grades,
			fields: {
				start: text('start'),
				duration: text('duration').trim(),
				position: text('position'),
				generalComments: text('generalComments').trim()
			},
			place: {
				plan: (await placesFor(event, sheet, now)).plan,
				location: text('location'),
				scenario: text('scenario'),
				difficulty: text('difficulty')
			},
			positions: await positionsFor(event, sheet, now),
			now
		});
		if (!check.ok || !check.startedAt || check.durationMinutes === null) {
			return fail(400, { toFix: check.toFix, problems: check.problems });
		}

		// The whole request judged again: this lesson's result and every other's.
		const next = left
			? rejudgedNothing(request)
			: await rejudgeRequest(db, request, { corrected: check.lesson }, filed);
		const values = {
			lines: correctedLines(sheet, grades, check.earlier, check.metBy),
			startedAt: check.startedAt,
			durationMinutes: check.durationMinutes,
			...check.place,
			position: text('position'),
			generalComments: text('generalComments').trim(),
			result: next.results[sheet.id] ?? check.result
		};
		// VATUSA cuts notes that are too long without saying so: counted, never trimmed.
		const over = gradesheetRecord({ ...sheet, ...values }).tooLongBy;
		if (over > 0) return fail(400, { error: tooLongMessage(over) });

		// Behind only where VATUSA holds the record and is being sent to.
		const vatusaLive = recordsSettings(event.platform?.env).mode === 'live';
		const vatusaOwed =
			sheet.vatusaRecordId !== null && sheet.vatusaMissingAt === null && vatusaLive;

		// A card move waiting on a pass this correction takes away is dropped.
		const stopping = await movesWaitingOn(db, sheet.enrollmentId, next.lost);
		const saved = await saveCorrection(
			db,
			{
				id: sheet.id,
				revision: sheet.revision,
				byCid: session.user.cid,
				values,
				enrollment: left ? null : { lessonPasses: next.passes, revision: request.revision },
				results: next.changed,
				shown: next.shown,
				vatusaOwed,
				vatusaLive
			},
			now
		);
		if (!saved.saved) return fail(409, { error: CORRECTION_STALE });

		await stopCardMoves(db, stopping, now);
		const corrected = (await getGradesheet(db, sheet.id)) ?? sheet;
		await tellGradesheetCorrected(db, event.platform?.env, corrected, request, session.user.cid);
		await sendCorrection(db, event.platform?.env, sheet.id, now).catch((err) =>
			console.error('[training-tools] sending a correction to VATUSA failed', err)
		);
		redirect(303, `/gradesheets/${sheet.id}?corrected${stopping.length > 0 ? '&cardStopped' : ''}`);
	}
};
