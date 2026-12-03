import { error, fail, redirect } from '@sveltejs/kit';
import { canManageTeachers } from '$lib/utils/permissions';
import { requireSession } from '$lib/server/guards';
import { getPeople, getRosterEmails } from '$lib/server/roster';
import { getTeacherResources } from '$lib/server/cms/teacher-resources';
import {
	completeExam,
	completeTraining,
	failExam,
	getEnrollment,
	claimExam,
	NOT_YOURS,
	type FlowResult,
	type TeacherActor
} from '$lib/server/enrollments';
import { toFacilityDate } from '$lib/server/jira/progress';
import {
	INITIALS_UNAVAILABLE,
	assignmentsFor,
	getAssignedEnrollments,
	getCurrentQualifications,
	readActiveTeacher,
	requestReads,
	studentRows
} from '$lib/server/teachers';
import { afterTrainingOptions, canCompleteTraining } from '$lib/course-completion';
import { mayClaimExam, mayExamine, mayRecordExam } from '$lib/server/enrollments/examiners';
import { examResultNote } from '$lib/exam-result';
import { trainingCompleteNote } from '$lib/mark-training-complete';
import { isAssignedTo, QUALIFICATION_CREDENTIALS, slotSummary } from '$lib/teachers';
import { mayTeachLesson } from '$lib/lesson-setup';
import { teacherDrafts } from '$lib/server/lessons/drafts';
import { owesCardMove } from '$lib/server/lessons/card-moves';
import { getGradesheet } from '$lib/server/lessons/gradesheets';
import { displayName } from '$lib/user';
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * A teacher's own dashboard: the students assigned to them, their slots, and
 * the end of each student's course.
 *
 * Open to anyone currently on the teacher roster — which comes from VATUSA's
 * ZID INS/MTR roles, not an identity role. `hooks.server.ts` has already
 * proved there is a session.
 *
 * A teacher can also be a student. Their own enrollment is never listed here
 * (see `assignmentsFor`), and nothing on this page touches their student view.
 *
 * Which cards are theirs goes by their initials, read from identity. While it
 * can't be asked they are shown without initials, and every action refuses.
 */
export const load: PageServerLoad = async ({ locals, platform, url }) => {
	const session = requireSession(locals);
	const { teacher } = await readActiveTeacher(
		locals.db,
		requestReads({ locals, platform }),
		session.user.cid
	);

	if (!teacher) {
		// Managers who are not teachers have the roster instead.
		redirect(303, canManageTeachers(session.roles) ? '/teachers' : '/');
	}

	// Streamed, not awaited: while the CMS is down each read waits out its
	// timeout, and the rest of the page should not wait with it. Hidden, not an
	// error, when the CMS cannot be read: nothing else here depends on it.
	const resources = getTeacherResources(platform?.env, locals.db).catch((err) => {
		console.error('Teacher resources could not be read from the CMS:', err);
		return [];
	});

	const [enrollments, people, qualifications, emails, drafts] = await Promise.all([
		getAssignedEnrollments(locals.db),
		getPeople(locals.db),
		getCurrentQualifications(locals.db, teacher.cid),
		getRosterEmails(locals.db),
		teacherDrafts(locals.db, teacher.cid)
	]);
	const draftFor = new Map(drafts.map((draft) => [draft.enrollmentId, draft]));

	// The gradesheet Finish has just filed (`?filed=`), for its own teacher only.
	const filedId = url?.searchParams.get('filed');
	const sheet = filedId ? await getGradesheet(locals.db, filedId) : null;
	const filed =
		sheet && sheet.teacherCid === teacher.cid
			? {
					id: sheet.id,
					plan: sheet.planCode,
					student:
						people.get(sheet.cid)?.name ??
						(await getEnrollment(locals.db, sheet.enrollmentId))?.submittedName ??
						sheet.cid,
					result: sheet.result,
					next: sheet.nextPlanCode,
					// The course it ended still owes the card its move (Jira refused it).
					cardWaiting: owesCardMove(sheet)
				}
			: null;

	const assignments = assignmentsFor(teacher, enrollments);
	// Keyed by plain string: a request's course need not be a credential (Custom Training).
	const levels = new Map<string, (typeof qualifications)[number]['level']>(
		qualifications.map((row) => [row.code, row.level])
	);
	const byId = new Map(enrollments.map((enrollment) => [enrollment.id, enrollment]));

	/**
	 * A row's lesson button: Resume their open draft for the student, whatever
	 * has changed since it was started; otherwise Teach, when they may teach the
	 * student a lesson (`mayTeachLesson`).
	 */
	const lessonOffer = (enrollment: Enrollment, draft: (typeof drafts)[number] | undefined) => ({
		teach: !draft && mayTeachLesson(enrollment, teacher, levels),
		resume: draft ? { id: draft.id, code: draft.planCode } : null
	});

	// The exams this teacher could claim or has claimed. Never their own
	// students': another evaluator examines those, and they are still under
	// "Your students".
	const atExam = enrollments.filter((enrollment) => enrollment.status === 'rating-exam');
	const listed = await Promise.all(
		atExam.map(async (enrollment) => {
			const mine = isAssignedTo(enrollment.reInstructor, teacher);
			return (
				(await mayExamine(enrollment, { part: 'claimant', teacher, levels })).ok ||
				(mine && (await mayExamine(enrollment, { part: 'on-card', teacher })).ok)
			);
		})
	);
	const exams = atExam.filter((_, index) => listed[index]);
	const mayAct = new Map(
		await Promise.all(
			exams.map(
				async (enrollment) =>
					[
						enrollment.id,
						{
							canClaim: await mayClaimExam(enrollment, teacher, levels),
							canComplete: await mayRecordExam(enrollment, teacher)
						}
					] as const
			)
		)
	);

	return {
		filed,
		teacher: {
			cid: teacher.cid,
			status: teacher.status,
			initials: teacher.initials,
			availability: teacher.availability,
			roles: teacher.roles
		},
		slots: slotSummary({
			status: teacher.status,
			studentSlots: teacher.studentSlots,
			inTraining: assignments.inTraining
		}),
		// Still listed at the exam stage: the teacher goes on filing reports for
		// practice sessions until the exam is done.
		students: studentRows(assignments.students, people).map((row) => {
			const enrollment = byId.get(row.enrollmentId)!;
			return {
				...row,
				notificationPreference: enrollment.notificationPreference,
				// Their own teacher has to be able to reach them. Only for these rows —
				// this teacher's students — and only where email is how they asked to
				// be reached.
				contactEmail:
					enrollment.notificationPreference === 'email'
						? (emails.get(enrollment.cid) ?? null)
						: null,
				canComplete: canCompleteTraining(enrollment, teacher),
				lesson: lessonOffer(enrollment, draftFor.get(enrollment.id)),
				// What "training complete" may lead to: one button each, saying so.
				next: afterTrainingOptions(enrollment.course)
			};
		}),
		exams: studentRows(exams, people).map((row) => {
			const enrollment = byId.get(row.enrollmentId)!;
			return {
				...row,
				taughtBy: enrollment.teacher,
				examiner: enrollment.reInstructor,
				...mayAct.get(enrollment.id)!
			};
		}),
		// Whether to show the exams panel when it is empty: only to someone who examines.
		evaluates: [...levels.values()].includes('evaluator'),
		selfAssigned: assignments.selfAssigned !== null,
		qualifications: QUALIFICATION_CREDENTIALS.map((credential) => ({
			code: credential.code,
			name: credential.name,
			level: levels.get(credential.code) ?? null
		})),
		resources
	};
};

/**
 * Who is acting, and on which request. A form action runs before any load, so
 * being a teacher is checked again here; whether **this** teacher may take
 * **this** step is the step's own check (`$lib/server/enrollments`), refused
 * as a 403.
 */
async function acting(event: Pick<RequestEvent, 'locals' | 'request' | 'platform'>) {
	const session = requireSession(event.locals);
	const { teacher, unavailable } = await readActiveTeacher(
		event.locals.db,
		requestReads(event),
		session.user.cid
	);
	if (!teacher) error(403, 'Only teachers can do this.');

	const form = await event.request.formData();
	const id = form.get('id');
	const enrollment = typeof id === 'string' && id ? await getEnrollment(event.locals.db, id) : null;
	const actor: TeacherActor = {
		kind: 'teacher',
		cid: teacher.cid,
		initials: teacher.initials,
		name: displayName(session.user)
	};

	return { actor, unavailable, enrollment, form };
}

const GONE = 'That request is no longer open. Reload the page.';

/**
 * Every action's first answer while any teacher's initials can't be read:
 * whose card it is goes by them, so nothing is checked or written until they can.
 */
const unreadable = () => fail(503, { flowError: INITIALS_UNAVAILABLE });

/** A step's answer: refused as not theirs (403), or as Jira's or the card's (502). */
function finish(result: FlowResult, done: string, enrollment: Enrollment) {
	if (!result.ok) {
		return fail(result.status ?? (result.refused ? 403 : 502), { flowError: result.message });
	}
	return { flowDone: `${done} for ${enrollment.submittedName}.` };
}

/** `/teach`'s buttons date the card with the day they are pressed. */
const today = () => toFacilityDate(new Date());

export const actions: Actions = {
	/**
	 * Named, like every action in this app — a `default` beside a named action
	 * breaks every POST to the route. `actions.test.ts` pins it.
	 */

	/** The assigned teacher: the card is dated, and moves on. */
	completeTraining: async (event) => {
		const { actor, unavailable, enrollment, form } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });

		// Only a course with a choice sends one; anything it does not allow is
		// refused, so a standard course cannot be steered past its exam from here.
		const next = form.get('next');
		const options = afterTrainingOptions(enrollment.course);
		const to = options.find((option) => option === next);
		// Not theirs at all is the 403 the step would give, before the choice is judged.
		if (next !== null && !to) {
			return fail(canCompleteTraining(enrollment, actor) ? 400 : 403, { flowError: NOT_YOURS });
		}

		const result = await completeTraining(event.locals.db, event.platform?.env, enrollment, actor, {
			to,
			on: today(),
			now: new Date(),
			// Not the report form's note: from here nothing was filed with VATUSA, so
			// the TA checks a CTRS record exists at audit (0038).
			comment: trainingCompleteNote(actor.name)
		});
		return finish(result, 'Training marked complete', enrollment);
	},

	/** An evaluator on the course claims the exam: they go on the card. */
	claimExam: async (event) => {
		const { actor, unavailable, enrollment } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });

		const result = await claimExam(event.locals.db, event.platform?.env, enrollment, actor);
		return finish(result, 'Exam claimed', enrollment);
	},

	/** The examiner on the card, after a pass: the exam is dated, and the card moves on. */
	completeExam: async (event) => {
		const { actor, unavailable, enrollment } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });

		const result = await completeExam(event.locals.db, event.platform?.env, enrollment, actor, {
			on: today(),
			comment: examResultNote('passed', actor.name)
		});
		return finish(result, 'Rating exam marked complete', enrollment);
	},

	/**
	 * The examiner on the card, after a fail: the card goes to the TA as Needs
	 * CATP, and the move stamps `RE Failed` with today.
	 */
	failExam: async (event) => {
		const { actor, unavailable, enrollment } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });

		const result = await failExam(event.locals.db, event.platform?.env, enrollment, actor, {
			comment: examResultNote('not-passed', actor.name)
		});
		return finish(result, 'Rating exam marked not passed', enrollment);
	}
};
