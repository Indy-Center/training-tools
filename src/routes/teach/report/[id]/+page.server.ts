import { error, fail, redirect } from '@sveltejs/kit';
import {
	blankReport,
	canReport,
	checkReport,
	finishChoices,
	isExaminerFor,
	otsChoices,
	readReport
} from '$lib/ctrs';
import { findCourse } from '$lib/courses';
import {
	completeExam,
	completeTraining,
	failExam,
	getEnrollment,
	type FlowResult,
	type TeacherActor
} from '$lib/server/enrollments';
import { toFacilityDate } from '$lib/server/jira/progress';
import { requireSession } from '$lib/server/guards';
import { getPeople } from '$lib/server/roster';
import { INITIALS_UNAVAILABLE, readActiveTeacher, requestReads } from '$lib/server/teachers';
import { fileTrainingRecord, recordsSettings } from '$lib/server/vatusa-records';
import { displayName } from '$lib/user';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * A training session report, filed in VATUSA's CTRS by the teacher (or
 * examiner) on the student's card. Opened from a button on `/teach`.
 *
 * The record is VATUSA's to keep: nothing is stored here yet.
 *
 * A report can also end the training: the teacher ticks "recommend for a
 * rating exam" or "mark the course complete", whichever the course has, and
 * once VATUSA has the report the card is moved (`completeTraining`).
 *
 * The examiner's report ends the exam the same way: passed moves the card on
 * to audit (`completeExam`), not passed to Needs CATP (`failExam`).
 *
 * `CTRS_SUBMIT` in wrangler.jsonc switches it: `live` files the record;
 * anything else asks VATUSA to check it and save nothing
 * (`$lib/server/vatusa-records`).
 */

/**
 * Who is reporting, and on whom. Run by the load and again by the action,
 * which runs before any load.
 *
 * Whose student it is goes by the teacher's initials. While identity can't be
 * asked for any teacher's, nobody is told the student isn't theirs: the answer
 * is `null`, for the load and the action to refuse in their own way.
 */
async function reporting(event: Pick<RequestEvent, 'locals' | 'params' | 'platform'>) {
	const session = requireSession(event.locals);
	const { teacher, unavailable } = await readActiveTeacher(
		event.locals.db,
		requestReads(event),
		session.user.cid
	);
	if (!teacher) error(403, 'Only teachers can file a training report.');
	if (unavailable) return null;

	const enrollment = await getEnrollment(event.locals.db, event.params.id);
	if (!enrollment || !canReport(enrollment, teacher)) {
		error(404, 'That student is not yours to report on, or their request has closed.');
	}

	return {
		session,
		teacher,
		enrollment,
		allowed: {
			examiner: isExaminerFor(enrollment, teacher),
			finish: finishChoices(enrollment, teacher)
		}
	};
}

/** The facility day of a session that started at `sessionDate`, `YYYY-MM-DD HH:MM` Zulu. */
function facilityDayOf(sessionDate: string): string {
	return toFacilityDate(new Date(`${sessionDate.replace(' ', 'T')}:00Z`));
}

export const load: PageServerLoad = async (event) => {
	const who = await reporting(event);
	if (!who) error(503, INITIALS_UNAVAILABLE);
	const { session, teacher, enrollment, allowed } = who;
	const people = await getPeople(event.locals.db);
	const { keySet, mode } = recordsSettings(event.platform?.env);

	return {
		student: {
			cid: enrollment.cid,
			name: people.get(enrollment.cid)?.name ?? enrollment.submittedName,
			course: enrollment.course,
			courseName: findCourse(enrollment.course)?.name ?? enrollment.course,
			status: enrollment.status
		},
		instructor: { cid: teacher.cid, name: displayName(session.user) },
		otsChoices: otsChoices(allowed.examiner),
		finishChoices: allowed.finish,
		blank: blankReport(new Date()),
		keySet,
		mode
	};
};

export const actions: Actions = {
	/** Named, like every action in this app: see `$lib/testing/named-actions`. */
	submit: async (event) => {
		const who = await reporting(event);
		const values = readReport(await event.request.formData());
		// Before anything goes to VATUSA or the card.
		if (!who) return fail(503, { values, errors: [INITIALS_UNAVAILABLE] });
		const { session, teacher, enrollment, allowed } = who;

		const checked = checkReport(values, allowed);
		if (!checked.ok) return fail(400, { values, errors: checked.errors });

		const filing = await fileTrainingRecord(
			event.platform?.env,
			enrollment.cid,
			teacher.cid,
			checked.record
		);
		switch (filing.outcome) {
			case 'no-key':
				return fail(503, {
					values,
					errors: ['No VATUSA API key is set, so the report cannot be filed from here.']
				});
			case 'test':
				// Kept on screen: nothing was saved, so they may want to file it again for real.
				return { values, tested: true };
			case 'unreachable':
				// Kept on screen too, but VATUSA may have it: sending it again could file it twice.
				return fail(502, {
					values,
					errors: ['VATUSA may have this report. Check its records before sending it again.']
				});
			case 'refused':
				console.error('CTRS report refused', { status: filing.status, message: filing.message });
				return fail(502, {
					values,
					errors: [
						filing.message === null
							? "VATUSA didn't say it kept the report. Check its records before sending it again."
							: `VATUSA refused the report: ${filing.message}`
					]
				});
		}
		const recordId = filing.id;

		// The report is with VATUSA now, so nothing below sends them back to the
		// form: filing it twice would be worse than a card left for a training admin.
		const { db } = event.locals;
		const env = event.platform?.env;
		const actor: TeacherActor = {
			kind: 'teacher',
			cid: teacher.cid,
			initials: teacher.initials,
			name: displayName(session.user)
		};
		// The card is dated with the session's day, not the day it was filed.
		const on = facilityDayOf(checked.record.sessionDate);

		// A step refused here (not theirs after all) leaves the card as one that
		// didn't move: the report is filed either way.
		let result: FlowResult | null = null;
		if (checked.finish) {
			result = await completeTraining(db, env, enrollment, actor, { to: checked.finish, on });
		} else if (checked.examResult === 'passed') {
			result = await completeExam(db, env, enrollment, actor, { on });
		} else if (checked.examResult === 'not-passed') {
			result = await failExam(db, env, enrollment, actor, { on });
		}

		let card = '';
		if (result) {
			if (!result.ok) console.error('CTRS report filed, card not moved', result.message);
			card = result.ok ? '&card=moved' : '&card=stuck';
		}
		// An exam's report is followed by VATUSA's evaluation form, which `/teach`
		// offers next.
		const evaluation = allowed.examiner ? `&evaluate=${enrollment.cid}` : '';
		redirect(303, `/teach?reported=${recordId ?? ''}${card}${evaluation}`);
	}
};
