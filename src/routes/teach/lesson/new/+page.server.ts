import { error, fail, redirect } from '@sveltejs/kit';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import {
	LESSONS_UNREADABLE,
	LESSON_STATUSES,
	checkSetup,
	mayTeachLesson,
	nextLessonPlan,
	setupPlans,
	type SetupPlan
} from '$lib/lesson-setup';
import { planAsStarted } from '$lib/lesson-draft';
import { earlierOn, mayBeNext, outstandingOn, settledPlans } from '$lib/passing';
import { filedLessons } from '$lib/server/lessons/gradesheets';
import { CmsError } from '$lib/server/cms';
import type { CourseEdition } from '$lib/server/cms/courseware';
import { getKeptEdition } from '$lib/server/enrollments/edition';
import { logOnRequest } from '$lib/server/activity';
import { requireSession } from '$lib/server/guards';
import { findOpenDraft, startDraft } from '$lib/server/lessons/drafts';
import { getPeople } from '$lib/server/roster';
import {
	INITIALS_UNAVAILABLE,
	getCurrentQualifications,
	readTeachers,
	requestReads
} from '$lib/server/teachers';
import { isTheirs, teacherNamed } from '$lib/teachers';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * Setting up a lesson: the teacher picks the lesson plan, where, and in the
 * sweatbox a scenario and difficulty, then Start makes the draft
 * (`$lib/server/lessons/drafts.ts`) and opens it at `/teach/lesson/[id]`.
 * Nothing is saved before Start.
 *
 * `?student=<cid>`: the student's request at In Training or Rating Exam.
 * Anyone but a teacher who may teach them a lesson (`mayTeachLesson`) gets a
 * 404, whatever the reason. A teacher with a draft already open for the
 * request is sent to it instead.
 */

function notFound(): never {
	error(404, 'Not found');
}

/**
 * Who is setting up a lesson, and for whom: run by the load and again by
 * Start, which runs before any load. Throws the 404, or a redirect to their
 * open draft.
 */
async function settingUp(event: Pick<RequestEvent, 'locals' | 'platform' | 'url'>) {
	const session = requireSession(event.locals);
	const { db } = event.locals;
	const { teachers, failed } = await readTeachers(db, requestReads(event));
	const teacher = teachers.find((row) => row.cid === session.user.cid && row.removedAt === null);
	if (!teacher) notFound();

	const student = event.url.searchParams.get('student');
	const qualifications = await getCurrentQualifications(db, teacher.cid);
	const levels = new Map(qualifications.map((row) => [row.code, row.level]));
	const request = student ? await lessonRequest(db, student, teacher, levels) : null;
	if (!request) notFound();

	const open = await findOpenDraft(db, request.id, teacher.cid);
	if (open) redirect(303, `/teach/lesson/${open.id}`);

	return { teacher, teachers, request, initialsUnavailable: failed.length > 0 };
}

/**
 * The student's request this teacher may teach a lesson on (`mayTeachLesson`):
 * of their open requests at In Training or Rating Exam, the one on a course
 * the teacher may teach, with an edition kept and gradesheets not ended.
 * None, or more than one, is null: which of two to teach isn't settled.
 */
async function lessonRequest(
	db: App.Locals['db'],
	cid: string,
	teacher: Parameters<typeof mayTeachLesson>[1],
	levels: Parameters<typeof mayTeachLesson>[2]
): Promise<Enrollment | null> {
	const rows = await db.query.enrollmentsTable.findMany({
		where: and(
			eq(enrollmentsTable.cid, cid),
			inArray(enrollmentsTable.status, [...LESSON_STATUSES]),
			isNull(enrollmentsTable.withdrawnAt)
		)
	});
	const teachable = rows.filter((row) => mayTeachLesson(row, teacher, levels));
	if (teachable.length > 1) {
		console.error(
			'[training-tools] a student has more than one request a lesson could be taught on',
			JSON.stringify({ cid, requests: teachable.map((row) => row.id) })
		);
	}
	return teachable.length === 1 ? teachable[0] : null;
}

/** The request's kept edition, or null when it can't be read: the CMS down with no copy. */
async function readEdition(
	event: Pick<RequestEvent, 'locals' | 'platform'>,
	request: Enrollment,
	now: Date
): Promise<CourseEdition | null> {
	try {
		const edition = await getKeptEdition(event.platform?.env, event.locals.db, request, now);
		if (!edition) {
			console.error(
				'[training-tools] the CMS has no kept edition for a request',
				JSON.stringify({ enrollment: request.id, edition: request.editionId })
			);
		}
		return edition;
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error('[training-tools] the edition could not be read for a lesson:', err.message);
		return null;
	}
}

export const load: PageServerLoad = async (event) => {
	const { teacher, teachers, request, initialsUnavailable } = await settingUp(event);
	// Whether this is a cover can go by the card's initials.
	if (initialsUnavailable) error(503, INITIALS_UNAVAILABLE);

	const people = await getPeople(event.locals.db);
	// A cover: the request has a teacher, and not this one (`isTheirs()`). Named
	// as the roster has them, or as the card does when they are nobody we know.
	const assigned = teacherNamed(request, 'teacher', teachers);
	const covering =
		request.teacher && !isTheirs(request, 'teacher', teacher)
			? {
					name:
						(assigned && (people.get(assigned.cid)?.name ?? assigned.preferredName)) ||
						request.teacher
				}
			: null;

	const [edition, filed] = await Promise.all([
		readEdition(event, request, new Date()),
		filedLessons(event.locals.db, request.id)
	]);
	const plans: SetupPlan[] = edition ? setupPlans(edition) : [];
	// The next the last filing chose, while the edition still has it; else the first plan not
	// passed or credited by placing.
	const settled = settledPlans(plans, request);
	const kept = request.nextLessonPlanId;
	const next =
		kept !== null && mayBeNext(plans, kept)
			? plans.find((plan) => plan.id === kept)!
			: nextLessonPlan(plans, settled);

	// Each plan already taught, with the outstanding items it has left.
	const repeats: Record<string, { outstanding: number }> = {};
	for (const plan of edition?.modules.flatMap((module) => module.lessonPlans) ?? []) {
		const minimum = (plan.minimum ?? edition!.defaultMinimum)?.position ?? null;
		if (!earlierOn(plan, minimum, filed).repeat) continue;
		repeats[plan.id] = { outstanding: outstandingOn(plan, minimum, filed).length };
	}

	return {
		student: {
			cid: request.cid,
			key: request.jiraIssueKey,
			name: people.get(request.cid)?.name ?? request.submittedName,
			course: request.course,
			status: request.status
		},
		covering,
		unreadable: edition ? null : LESSONS_UNREADABLE,
		plans,
		next: next?.id ?? null,
		repeats
	};
};

export const actions: Actions = {
	/** Named, like every action in this app: see `$lib/testing/named-actions`. */
	start: async (event) => {
		const { teacher, request, initialsUnavailable } = await settingUp(event);
		const form = await event.request.formData();
		if (initialsUnavailable) return fail(503, { error: INITIALS_UNAVAILABLE });

		const now = new Date();
		const edition = await readEdition(event, request, now);
		if (!edition) return fail(503, { error: LESSONS_UNREADABLE });

		const checked = checkSetup(form, setupPlans(edition));
		if (!checked.ok) return fail(400, { problems: checked.problems });

		const { draft, started } = await startDraft(
			event.locals.db,
			{
				enrollmentId: request.id,
				teacherCid: teacher.cid,
				setup: checked.setup,
				editionUpdatedAt: edition.version.updatedAt,
				planAsStarted: planAsStarted(edition, checked.setup.planId)
			},
			now
		);
		if (started) {
			const plan = setupPlans(edition).find((choice) => choice.id === checked.setup.planId);
			await logOnRequest(event.locals.db, request, 'lesson.started', {
				note: plan ? `${plan.code} ${plan.title}` : undefined,
				at: now
			});
		}
		redirect(303, `/teach/lesson/${draft.id}`);
	}
};
