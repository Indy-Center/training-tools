import { error, fail, redirect } from '@sveltejs/kit';
import { toastFromServer } from '@indy-center/centerline-svelte';
import { blankReport, checkReport, finishChoices, otsChoices, readReport } from '$lib/ctrs';
import { getCataloguePositions } from '$lib/server/cms/positions';
import {
	completeExam,
	completeTraining,
	courseEndRefusal,
	failExam,
	getEnrollment,
	type FlowResult,
	type TeacherActor
} from '$lib/server/enrollments';
import { tellCoverReport } from '$lib/server/enrollments/cover-report';
import { heldRating } from '$lib/server/enrollments/held-rating';
import { reportResult, reportRole } from '$lib/server/enrollments/student-actions';
import { toFacilityDate } from '$lib/server/jira/progress';
import { logOnRequest } from '$lib/server/activity';
import { requireSession } from '$lib/server/guards';
import { getPeople } from '$lib/server/roster';
import {
	getCurrentQualifications,
	INITIALS_UNAVAILABLE,
	readActiveTeacher,
	requestReads
} from '$lib/server/teachers';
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
async function reporting(event: Pick<RequestEvent, 'locals' | 'params' | 'platform'>, now: Date) {
	const session = requireSession(event.locals);
	const { teacher, unavailable } = await readActiveTeacher(
		event.locals.db,
		requestReads(event),
		session.user.cid
	);
	if (!teacher) error(403, 'Only teachers can file a training report.');
	if (unavailable) return null;

	const enrollment = await getEnrollment(event.locals.db, event.params.id);
	const levels = new Map(
		(await getCurrentQualifications(event.locals.db, teacher.cid)).map((row) => [
			row.code,
			row.level
		])
	);
	const role = enrollment ? reportRole(enrollment, teacher, levels) : null;
	if (!enrollment || !role) {
		error(404, 'That student is not yours to report on, or their request has closed.');
	}

	// Theirs to end, and then only once the course may end: a gradesheet
	// student's every lesson plan passed. The tick is hidden until it may.
	const finish = finishChoices(
		enrollment,
		teacher,
		await heldRating(event.locals.db, enrollment.cid)
	);
	const notYet =
		finish.length > 0
			? await courseEndRefusal(event.platform?.env, event.locals.db, enrollment, now)
			: null;

	const result = await reportResult(event.locals.db, enrollment, teacher, levels);
	return {
		session,
		teacher,
		enrollment,
		role,
		notYet,
		allowed: { examiner: result.gives, finish: notYet ? [] : finish },
		// Why the examiner on the card has no result to give, when it is the 40% rule.
		resultRefused: result.refused
	};
}

export const load: PageServerLoad = async (event) => {
	const who = await reporting(event, new Date());
	if (!who) error(503, INITIALS_UNAVAILABLE);
	const { session, teacher, enrollment, allowed, resultRefused } = who;
	const people = await getPeople(event.locals.db);
	const { keySet, mode } = recordsSettings(event.platform?.env);
	// The positions offered for the session. Without them, only a callsign typed
	// the way VATUSA takes it is offered: the report can still be filed.
	const positions = await getCataloguePositions(event.platform?.env, event.locals.db).catch(
		(err) => {
			console.error('The CMS catalogue could not be read for the training report:', err);
			return [];
		}
	);

	return {
		student: {
			cid: enrollment.cid,
			name: people.get(enrollment.cid)?.name ?? enrollment.submittedName,
			course: enrollment.course
		},
		instructor: { cid: teacher.cid, name: displayName(session.user) },
		otsChoices: otsChoices(allowed.examiner),
		resultRefused,
		finishChoices: allowed.finish,
		positions,
		blank: blankReport(new Date()),
		keySet,
		mode
	};
};

export const actions: Actions = {
	/** Named, like every action in this app: see `$lib/testing/named-actions`. */
	submit: async (event) => {
		const now = new Date();
		const who = await reporting(event, now);
		const values = readReport(await event.request.formData());
		// Before anything goes to VATUSA or the card.
		if (!who) return fail(503, { values, errors: [INITIALS_UNAVAILABLE] });
		const { session, teacher, enrollment, role, allowed, notYet } = who;
		// A tick sent while the course can't end yet is refused whole, before VATUSA.
		if (notYet && values.finish !== '') {
			return fail(notYet.status, { values, errors: [notYet.message] });
		}

		// Each problem with the control it belongs to; `errors` is kept for a
		// refusal of the whole report.
		const checked = checkReport(values, allowed);
		if (!checked.ok) return fail(400, { values, problems: checked.problems });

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
		await logOnRequest(event.locals.db, enrollment, 'report.filed', {
			note: `${values.position}, VATUSA record ${recordId}`,
			at: now
		});

		// A cover's report tells the student's assigned teacher: only once VATUSA
		// has it (a test files nothing), and without waiting on what it settles.
		if (role === 'cover') {
			await tellCoverReport(event.locals.db, event.platform?.env, requestReads(event), enrollment, {
				coverName: displayName(session.user),
				start: checked.start,
				position: values.position
			});
		}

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
		const on = toFacilityDate(checked.start);

		// A step refused here (not theirs after all) leaves the card as one that
		// didn't move: the report is filed either way.
		let result: FlowResult | null = null;
		if (checked.finish) {
			result = await completeTraining(db, env, enrollment, actor, {
				to: checked.finish,
				on,
				now
			});
		} else if (checked.examResult === 'passed') {
			result = await completeExam(db, env, enrollment, actor, { on });
		} else if (checked.examResult === 'not-passed') {
			result = await failExam(db, env, enrollment, actor, { on });
		}

		if (result && !result.ok) console.error('CTRS report filed, card not moved', result.message);
		const moved = result?.ok === true;
		toastFromServer(
			event.cookies,
			'success',
			`Training report filed with VATUSA (record ${recordId})${moved ? ", and the student's enrollment was updated" : ''}.`
		);

		// `/teach` keeps an Alert for a card left behind, and offers an exam's
		// VATUSA evaluation form next.
		const next = new URLSearchParams();
		if (result && !result.ok) next.set('card', 'stuck');
		if (allowed.examiner) next.set('evaluate', enrollment.cid);
		redirect(303, next.size > 0 ? `/teach?${next}` : '/teach');
	}
};
