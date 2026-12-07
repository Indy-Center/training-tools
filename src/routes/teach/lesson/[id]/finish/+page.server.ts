import { error, fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { STATUS_LABELS } from '$lib/enrollment-status';
import type { InsertGradesheet } from '$lib/db/schema/gradesheets';
import { gradesheetRecord, tooLongMessage } from '$lib/gradesheet-ctrs';
import type { LessonDraft } from '$lib/db/schema/lessons';
import { LESSON_UNREADABLE, STALE_DRAFT, hm, requestMoved } from '$lib/lesson-draft';
import {
	changesKey,
	checkFinish,
	gradesheetLines,
	outlineTitles,
	positionChoices,
	type FinishFields,
	type FinishTask
} from '$lib/lesson-finish';
import { setupPlans } from '$lib/lesson-setup';
import { settledPlans, type FiledLesson } from '$lib/passing';
import { requireSession } from '$lib/server/guards';
import { fileDraft } from '$lib/server/lessons/drafts';
import { getGradesheet, namedLessons } from '$lib/server/lessons/gradesheets';
import { openDraft, readLesson } from '$lib/server/lessons/open';
import { rejudgeRequest } from '$lib/server/lessons/rejudging';
import { recordsSettings } from '$lib/server/vatusa-records';
import { tellGradesheetSaved } from '$lib/server/lessons/told';
import { sendGradesheet } from '$lib/server/lessons/vatusa-filing';
import { moveCardForGradesheet } from '$lib/server/lessons/card-moves';
import { readTeachers, requestReads } from '$lib/server/teachers';
import {
	afterTrainingOptions,
	canCompleteTraining,
	type AfterTraining
} from '$lib/course-completion';
import { teacherNamed } from '$lib/teachers';
import { heldRating } from '$lib/server/enrollments/held-rating';
import { presetPosition } from '$lib/server/lessons/position';
import { getPeople } from '$lib/server/roster';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * Finishing a lesson: what is left to fix, its result, the next lesson plan,
 * its start, duration, position and general comments, then File, which saves
 * the gradesheet and deletes the draft in one step (`fileDraft`), tells the
 * student and, on a cover, their teacher (`tellGradesheetSaved`), then sends
 * the gradesheet to VATUSA (`sendGradesheet`). Where its Next ended the course
 * (only the assigned teacher's may, once nothing is left to pass), it then
 * moves the card (`moveCardForGradesheet`). The rules are
 * `$lib/lesson-finish`'s and `$lib/passing`'s.
 *
 * Opened, like the lesson, only by the teacher who started it while they are
 * on the teacher roster; anyone else gets a 404.
 */

/** Where File sends its teacher: `/teach`, which says what was filed. */
const filedAt = (id: string) => `/teach?filed=${encodeURIComponent(id)}`;

/**
 * What Finish checks and files, read now: the plan as it is, the grades, the
 * lessons already filed, the edition's plans and the positions offered. Null
 * while the edition or the catalogue can't be read, or nothing has the plan.
 */
async function finishing(
	event: Pick<RequestEvent, 'locals' | 'platform'>,
	draft: LessonDraft,
	request: Enrollment,
	now: Date
) {
	const [lesson, named] = await Promise.all([
		readLesson(event, draft, request, now),
		namedLessons(event.locals.db, request.id)
	]);
	// A voided gradesheet counts towards nothing.
	const standing = named.filter((sheet) => sheet.voided === null);
	const filed = standing.map(({ id, planId, startedAt, minimumPosition, lines }): FiledLesson => ({
		id,
		planId,
		startedAt,
		minimumPosition,
		lines
	}));
	const { edition, catalogue, plan, scale, minimum, scenario, content } = lesson;
	if (!edition || !catalogue || !plan) return null;

	const tasks: FinishTask[] = plan.tasks.map((t) => ({
		id: t.id,
		number: t.task.number,
		name: t.task.name,
		required: t.required,
		statements: t.statements
	}));
	const plans = setupPlans(edition);
	return {
		edition,
		catalogue,
		plan,
		tasks,
		scale,
		minimum,
		scenario,
		grades: content.grades,
		filed,
		// What each of them reads now, for saying what a start typed in earlier changes.
		stored: standing.map(({ id, planCode, result }) => ({ id, planCode, result })),
		passes: request.lessonPasses ?? {},
		plans,
		// The plans passed, and those placing credited.
		settled: [...settledPlans(plans, request)],
		positions: positionChoices(catalogue.positions)
	};
}

/**
 * How the course may end at Finish (decisions/0049): `courseEndings`, its
 * places after training, by the rating the student holds; `endings`, those the teacher finishing may choose,
 * which is all of them for the assigned teacher while the request is In
 * Training and none for anyone else; and for a cover, the assigned teacher's
 * name, to be told who can. Whether everything is passed is `checkFinish`'s.
 * Teachers are matched by identity's initials: while they can't be read,
 * nothing is offered and nobody named.
 */
async function whoEnds(
	event: Pick<RequestEvent, 'locals' | 'platform'>,
	request: Enrollment,
	cid: string,
	people: Map<string, { name: string }>
): Promise<{
	courseEndings: AfterTraining[];
	endings: AfterTraining[];
	assignedTeacher: string | null;
}> {
	const courseEndings = afterTrainingOptions(
		request.course,
		await heldRating(event.locals.db, request.cid)
	);
	const none = { courseEndings, endings: [], assignedTeacher: null };
	if (request.status !== 'in-training') return none;

	const { teachers } = await readTeachers(event.locals.db, requestReads(event));
	const me = teachers.find((teacher) => teacher.cid === cid);
	if (me && canCompleteTraining(request, me)) return { ...none, endings: courseEndings };

	const assigned = teacherNamed(request, 'teacher', teachers);
	if (!assigned || assigned.cid === cid) return none;
	return { ...none, assignedTeacher: people.get(assigned.cid)?.name ?? assigned.cid };
}

export const load: PageServerLoad = async (event) => {
	const { draft, request } = await openDraft(event);
	const now = new Date();
	const [finish, people] = await Promise.all([
		finishing(event, draft, request, now),
		getPeople(event.locals.db)
	]);
	if (!finish) error(503, LESSON_UNREADABLE);
	const ends = await whoEnds(event, request, draft.teacherCid, people);

	// From Start to now, as the lesson's timer has it.
	const elapsed = Math.round((now.getTime() - draft.startedAt.getTime()) / 60_000);
	const timed = elapsed > 0 && elapsed < 24 * 60;
	const position = await presetPosition({
		location: draft.location,
		cid: request.cid,
		scenario: finish.scenario,
		planScenarios: finish.plan.scenarios.filter((scenario) => !scenario.retired),
		catalogue: finish.catalogue.positions,
		positions: finish.positions,
		start: draft.startedAt,
		// The lesson's end is this moment only while that gives it a duration.
		end: timed ? now : null
	});
	return {
		draft: { id: draft.id, revision: draft.revision, startedAt: draft.startedAt },
		/** The request's status now: File refuses if it is another when it runs. */
		status: request.status,
		student: {
			cid: request.cid,
			name: people.get(request.cid)?.name ?? request.submittedName
		},
		plan: {
			id: finish.plan.id,
			code: finish.plan.code,
			title: finish.plan.title,
			time: finish.plan.time,
			tasks: finish.tasks
		},
		minimumPosition: finish.minimum?.position ?? null,
		grades: finish.grades,
		filed: finish.filed,
		stored: finish.stored,
		passes: finish.passes,
		plans: finish.plans.map(({ id, code, title, isExam }) => ({ id, code, title, isExam })),
		settled: finish.settled,
		positions: finish.positions,
		/** The position offered first, by where the lesson was taught; null to be picked. */
		position,
		duration: timed ? hm(elapsed) : '',
		...ends
	};
};

export const actions: Actions = {
	/**
	 * File the lesson, made from the revision Finish was opened at: a 409 with
	 * the moved message when the request is no longer at the status Finish was
	 * opened at (checked before anything else), a 400 with
	 * what is left to fix and each field's refusal, or with how far its notes are
	 * over what VATUSA holds, a 409 with the stale message when the draft was
	 * saved since, a 409 naming the changes to confirm (`confirm`, as
	 * `changesKey()` has them) when its start changes the result of a lesson
	 * already filed and `confirmed` doesn't name exactly those, and otherwise
	 * the gradesheet saved, the
	 * request's other lessons given the result they now have, the request's
	 * passes and next kept and the draft deleted, in one step. Filed a
	 * second time, it goes to `/teach` as the first did.
	 */
	file: async (event) => {
		const session = requireSession(event.locals);
		const { db } = event.locals;
		const already = await getGradesheet(db, event.params.id);
		if (already?.teacherCid === session.user.cid) redirect(303, filedAt(already.id));

		const { draft, request } = await openDraft(event);
		const form = await event.request.formData();
		const text = (name: string) => {
			const value = form.get(name);
			return typeof value === 'string' ? value : '';
		};
		// A status change doesn't move the request's revision, so the request is
		// compared with the status Finish was opened at (sent back as `status`).
		// First, so a moved request wins over every refusal or confirm below. A
		// change between this and `fileDraft`'s batch still files.
		if (text('status') !== request.status) {
			const people = await getPeople(db);
			const name = people.get(request.cid)?.name ?? request.submittedName;
			const status = STATUS_LABELS[request.status] ?? request.status;
			return fail(409, { error: requestMoved(name, status) });
		}
		if (Number(text('revision')) !== draft.revision) return fail(409, { error: STALE_DRAFT });

		const now = new Date();
		const finish = await finishing(event, draft, request, now);
		if (!finish || request.editionId === null) return fail(503, { error: LESSON_UNREADABLE });

		const fields: FinishFields = {
			next: text('next'),
			start: text('start'),
			duration: text('duration').trim(),
			position: text('position'),
			generalComments: text('generalComments').trim()
		};
		const { plan, minimum, scale, scenario } = finish;
		const minimumPosition = minimum?.position ?? null;
		const { endings } = await whoEnds(event, request, draft.teacherCid, new Map());
		const check = checkFinish({
			draftId: draft.id,
			draftStartedAt: draft.startedAt,
			plan: { id: plan.id, time: plan.time, tasks: finish.tasks },
			minimumPosition,
			grades: finish.grades,
			filed: finish.filed,
			stored: finish.stored,
			passes: finish.passes,
			plans: finish.plans,
			settled: finish.settled,
			positions: finish.positions,
			endings,
			fields,
			now
		});
		// What File refuses before anything is filed starts here, each leaving the
		// draft as it is: what is left to fix, then notes too long for VATUSA,
		// then (last, `unconfirmed` below) a start that changes a lesson already
		// filed and wasn't confirmed. A further refusal goes here, ahead of them.
		if (!check.ok || !check.startedAt || check.durationMinutes === null) {
			return fail(400, { toFix: check.toFix, problems: check.problems });
		}

		const next = finish.plans.find((p) => p.id === fields.next) ?? null;
		const point = (p: NonNullable<typeof minimum>) => ({
			position: p.position,
			number: p.number,
			label: p.label,
			description: p.description
		});
		// The whole request judged again with this lesson among the others: a
		// start typed in earlier can change a lesson already filed, and a pass
		// already kept is never taken away by a filing.
		const judged = await rejudgeRequest(db, request, { filed: check.lesson }, finish.filed);

		const gradesheet = {
			enrollmentId: request.id,
			cid: request.cid,
			course: request.course,
			teacherCid: draft.teacherCid,
			lessonPlanId: plan.id,
			planCode: plan.code,
			planTitle: plan.title,
			editionId: request.editionId,
			// The edition the lesson was read from says its own number.
			editionNumber: finish.edition.version.number,
			outline: outlineTitles(plan.outline),
			lines: gradesheetLines(
				finish.tasks,
				finish.grades,
				check.earlier,
				minimumPosition,
				check.metBy
			),
			minimum: minimum ? point(minimum) : null,
			scaleName: scale?.name ?? null,
			scale: (scale?.points ?? []).map(point),
			location: draft.location,
			scenarioName: scenario?.name ?? null,
			difficulty: draft.difficulty,
			position: fields.position,
			startedAt: check.startedAt,
			durationMinutes: check.durationMinutes,
			generalComments: fields.generalComments,
			result: judged.results[draft.id] ?? check.result,
			nextLessonPlanId: next?.id ?? null,
			nextPlanCode: next?.code ?? null,
			nextPlanTitle: next?.title ?? null,
			endsCourse: check.ending,
			filedAt: now
		} satisfies Omit<InsertGradesheet, 'id'>;
		// VATUSA cuts notes that are too long without saying so: counted here, never trimmed.
		const over = gradesheetRecord({ ...gradesheet, id: draft.id }).tooLongBy;
		if (over > 0) return fail(400, { error: tooLongMessage(over) });
		// A start typed in before a lesson already filed, changing its result,
		// files only once the teacher has confirmed exactly those changes: the
		// start itself is never refused.
		const unconfirmed = changesKey(check.changes);
		if (unconfirmed !== '' && text('confirmed') !== unconfirmed) {
			return fail(409, { confirm: unconfirmed });
		}

		const result = await fileDraft(
			db,
			{
				id: draft.id,
				teacherCid: draft.teacherCid,
				revision: draft.revision,
				gradesheet,
				enrollment: {
					id: request.id,
					revision: request.revision,
					lessonPasses: judged.passes,
					nextLessonPlanId: next?.id ?? null
				},
				results: judged.changed,
				shown: judged.shown,
				vatusaLive: recordsSettings(event.platform?.env).mode === 'live'
			},
			now
		);
		if (result.filed) {
			// Told once, by the File that saved it, and before VATUSA is asked:
			// people are told it is saved, not that it is filed.
			const saved = result.saved ? await getGradesheet(db, draft.id) : null;
			if (saved) {
				await tellGradesheetSaved(db, event.platform?.env, requestReads(event), saved, request);
			}
			// Sent to VATUSA at once. Whatever comes of it, the gradesheet is saved
			// and the teacher goes on: the 10-minute job tries again.
			await sendGradesheet(db, event.platform?.env, draft.id, now).catch((err) =>
				console.error('[training-tools] sending a gradesheet to VATUSA failed', err)
			);
			// A course it ended moves the card now, whatever VATUSA said; a move
			// Jira refuses stays on the gradesheet, and the 10-minute job retries it.
			if (result.saved && check.ending) {
				await moveCardForGradesheet(db, event.platform?.env, draft.id, now).catch((err) =>
					console.error('[training-tools] moving the card for a gradesheet failed', err)
				);
			}
			redirect(303, filedAt(draft.id));
		}
		if (result.stale) {
			// A request that moved to another status since Finish read it has its own message.
			const current = await db.query.enrollmentsTable.findFirst({
				columns: { status: true },
				where: eq(enrollmentsTable.id, request.id)
			});
			if (current && current.status !== request.status) {
				const people = await getPeople(db);
				const name = people.get(request.cid)?.name ?? request.submittedName;
				const status = STATUS_LABELS[current.status] ?? current.status;
				return fail(409, { error: requestMoved(name, status) });
			}
			return fail(409, { error: STALE_DRAFT });
		}
		error(404, 'Not found');
	}
};
