import { error, fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import {
	correctionGrades,
	correctedLines,
	checkCorrection,
	gradesFromForm
} from '$lib/gradesheet-correction';
import { gradesheetRecord, tooLongMessage } from '$lib/gradesheet-ctrs';
import { hm } from '$lib/lesson-draft';
import { positionChoices } from '$lib/lesson-finish';
import { CmsError } from '$lib/server/cms';
import { getCatalogue } from '$lib/server/cms/courseware';
import type { Database } from '$lib/server/db';
import { getEnrollment } from '$lib/server/enrollments';
import { requireSession } from '$lib/server/guards';
import {
	CORRECTION_STALE,
	correctionAccess,
	recalculated,
	saveCorrection
} from '$lib/server/lessons/corrections';
import { filedLessons, getGradesheet } from '$lib/server/lessons/gradesheets';
import { tellGradesheetCorrected } from '$lib/server/lessons/told';
import { sendCorrection } from '$lib/server/lessons/vatusa-update';
import { getPeople } from '$lib/server/roster';
import { recordsSettings } from '$lib/server/vatusa-records';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * Correcting a gradesheet (`/gradesheets/[id]/correct`): who may is
 * `correctionAccess`, and every rule is Finish's, over the gradesheet's own
 * copied tasks, scale and minimum (`$lib/gradesheet-correction`). A member who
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

async function open(event: Pick<RequestEvent, 'locals' | 'params'>) {
	const session = requireSession(event.locals);
	const sheet = await getGradesheet(event.locals.db, event.params.id);
	if (!sheet) error(404, 'Not found');
	const access = await correctionAccess(event.locals.db, session, sheet);
	return { session, sheet, access };
}

export const load: PageServerLoad = async (event) => {
	const { sheet, access } = await open(event);
	if (!access.ok) {
		if (access.status === 404) error(404, 'Not found');
		redirect(303, `/gradesheets/${sheet.id}`);
	}
	const { db } = event.locals;
	const [people, filed, positions] = await Promise.all([
		getPeople(db),
		filedLessons(db, sheet.enrollmentId),
		positionsFor(event, sheet, new Date())
	]);
	const request = await getEnrollment(db, sheet.enrollmentId);
	const grades = correctionGrades(sheet.lines);

	return {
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
			position: sheet.position,
			generalComments: sheet.generalComments
		},
		grades,
		filed,
		positions,
		student: {
			cid: sheet.cid,
			name: people.get(sheet.cid)?.name ?? request?.submittedName ?? sheet.cid
		}
	};
};

/** What saving a correction needs of the gradesheet's other lessons: their stored results. */
async function storedResults(db: Database, enrollmentId: string) {
	const rows = await db
		.select({ id: gradesheetsTable.id, result: gradesheetsTable.result })
		.from(gradesheetsTable)
		.where(eq(gradesheetsTable.enrollmentId, enrollmentId));
	return new Map(rows.map((row) => [row.id, row.result]));
}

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
		const text = (name: string) => {
			const value = form.get(name);
			return typeof value === 'string' ? value : '';
		};
		if (Number(text('revision')) !== sheet.revision) return fail(409, { error: CORRECTION_STALE });

		const request = await getEnrollment(db, sheet.enrollmentId);
		if (!request) error(404, 'Not found');
		const now = new Date();
		const filed = await filedLessons(db, sheet.enrollmentId);
		const grades = gradesFromForm(sheet, form);
		const check = checkCorrection({
			sheet,
			others: filed,
			grades,
			fields: {
				start: text('start'),
				duration: text('duration').trim(),
				position: text('position'),
				generalComments: text('generalComments').trim()
			},
			positions: await positionsFor(event, sheet, now),
			now
		});
		if (!check.ok || !check.startedAt || check.durationMinutes === null) {
			return fail(400, { toFix: check.toFix, problems: check.problems });
		}

		const values = {
			lines: correctedLines(sheet, grades, check.earlier),
			startedAt: check.startedAt,
			durationMinutes: check.durationMinutes,
			position: text('position'),
			generalComments: text('generalComments').trim(),
			result: check.result
		};
		// VATUSA cuts notes that are too long without saying so: counted, never trimmed.
		const over = gradesheetRecord({ ...sheet, ...values }).tooLongBy;
		if (over > 0) return fail(400, { error: tooLongMessage(over) });

		const next = recalculated(filed, check.lesson, request.lessonPasses ?? {});
		const stored = await storedResults(db, sheet.enrollmentId);
		const results = Object.fromEntries(
			Object.entries(next.results).filter(
				([id, result]) => id !== sheet.id && stored.get(id) !== result
			)
		);
		// Behind only where VATUSA holds the record and is being sent to.
		const vatusaOwed =
			sheet.vatusaRecordId !== null &&
			sheet.vatusaMissingAt === null &&
			recordsSettings(event.platform?.env).mode === 'live';

		const saved = await saveCorrection(
			db,
			{
				id: sheet.id,
				revision: sheet.revision,
				byCid: session.user.cid,
				values,
				enrollment: { lessonPasses: next.passes },
				results,
				vatusaOwed
			},
			now
		);
		if (!saved.saved) return fail(409, { error: CORRECTION_STALE });

		const corrected = (await getGradesheet(db, sheet.id)) ?? sheet;
		await tellGradesheetCorrected(db, event.platform?.env, corrected, request, session.user.cid);
		await sendCorrection(db, event.platform?.env, sheet.id, now).catch((err) =>
			console.error('[training-tools] sending a correction to VATUSA failed', err)
		);
		redirect(303, `/gradesheets/${sheet.id}?corrected`);
	}
};
