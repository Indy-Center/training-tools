/**
 * What `/` shows a student of their own open request, beyond the request row:
 * who teaches and examines them, and their lessons. See `$lib/own-request.ts`
 * and decision 0051.
 *
 * Reads the kept edition through `getKeptEdition()`, the gradesheets through
 * `$lib/server/lessons/gradesheets`, and decides next only with `$lib/passing`.
 */
import type { Database } from '$lib/server/db';
import type { Enrollment } from '$lib/db/schema/enrollments';
import { CmsError } from '$lib/server/cms';
import { getCurrentEdition, type CourseEdition } from '$lib/server/cms/courseware';
import { findGradesheetsCourse, isGradesheetsOn } from '$lib/server/courses/gradesheets';
import { recordFacilityDay } from '$lib/server/ctrs-records';
import { toFacilityDate } from '$lib/server/jira/progress';
import { filedLessons, lastLesson, namedLessons } from '$lib/server/lessons/gradesheets';
import { readTrainingRecords } from '$lib/server/vatusa-records';
import { ownTimeline, type TimelineRecord, type TimelineStep } from '$lib/own-timeline';
import { getPeople } from '$lib/server/roster';
import { readBio } from '$lib/server/community';
import {
	findTeacherForStudent,
	findTeacherWithCid,
	type IdentityReads,
	type TeacherForStudent
} from '$lib/server/teachers';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { earlierOn, mayBeNext, plansOutstanding, settledPlans } from '$lib/passing';
import {
	NO_LESSONS,
	libraryPlanUrl,
	outlineTitles,
	studentResources,
	type LastLesson,
	type NextLesson,
	type OwnLessons
} from '$lib/own-request';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { filedBy } from '$lib/server/own-records';
import { eq } from 'drizzle-orm';
import { getKeptEdition } from './edition';
import { heldRating } from './held-rating';

export type OwnRequestPeople = {
	/** `bio` is community-website's, null when they have none or it can't be read. */
	teacher: (TeacherForStudent & { bio: string | null }) | null;
	/** At the rating exam only. */
	examiner: TeacherForStudent | null;
};

/**
 * The request's teacher, and at the rating exam its examiner, as the student
 * sees them. The teacher's bio is read by their CID, which stays here, and
 * only where the teacher's panel is drawn: not for a paused request (`paused`).
 */
export async function ownRequestPeople(
	env: Partial<Env> | undefined,
	db: Database,
	reads: IdentityReads,
	request: Pick<
		Enrollment,
		'status' | 'teacher' | 'teacherCid' | 'reInstructor' | 'reInstructorCid'
	>,
	{ paused = false }: { paused?: boolean } = {}
): Promise<OwnRequestPeople> {
	const [found, examiner] = await Promise.all([
		findTeacherWithCid(db, reads, request.teacher, request.teacherCid),
		request.status === 'rating-exam'
			? findTeacherForStudent(db, reads, request.reInstructor, request.reInstructorCid)
			: Promise.resolve(null)
	]);
	const bio = found?.cid && !paused ? await readBio(env, found.cid) : null;
	return { teacher: found ? { ...found.shown, bio } : null, examiner };
}

/**
 * The edition a request's lessons come from: the kept one, for a gradesheet
 * student; on the waitlist of a course switched on, the course's current one.
 * `unreadable` when there should be one and it can't be read (the CMS down
 * with no copy, or a kept edition the CMS doesn't have).
 */
export type OwnEdition = { edition: CourseEdition | null; unreadable: boolean };

/** The edition for `/`, read once for the lessons and the timeline. */
export async function ownEdition(
	env: Partial<Env> | undefined,
	db: Database,
	request: Pick<Enrollment, 'id' | 'course' | 'status' | 'editionId'>,
	now: Date
): Promise<OwnEdition> {
	if (isGradesheetStudent(request)) {
		const edition = await readEdition(env, db, request, now);
		return { edition, unreadable: edition === null };
	}
	if (
		request.status !== 'waitlist' ||
		!findGradesheetsCourse(request.course) ||
		!(await isGradesheetsOn(db, request.course))
	) {
		return { edition: null, unreadable: false };
	}
	try {
		return { edition: await getCurrentEdition(env, db, request.course, now), unreadable: false };
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error(
			`[training-tools] the current edition of ${request.course} could not be read`,
			err
		);
		return { edition: null, unreadable: true };
	}
}

/**
 * The student's lessons: the last filed, for a gradesheet student; at In
 * Training the next, while their gradesheets haven't ended; at the rating
 * exam, the exam's plan. `read` is `ownEdition()`'s.
 */
export async function ownLessons(
	db: Database,
	request: Pick<
		Enrollment,
		| 'id'
		| 'status'
		| 'editionId'
		| 'gradesheetsEndedOn'
		| 'lessonPasses'
		| 'creditedPlanIds'
		| 'nextLessonPlanId'
	>,
	read: OwnEdition
): Promise<OwnLessons> {
	if (!isGradesheetStudent(request)) return NO_LESSONS;

	const last = await readLast(db, request.id);
	const wantsNext = request.status === 'in-training' && request.gradesheetsEndedOn === null;
	const wantsExam = request.status === 'rating-exam';
	if (!wantsNext && !wantsExam) return { ...NO_LESSONS, last };

	const edition = read.edition;
	if (!edition) return { ...NO_LESSONS, last, unreadable: true };

	const plans = edition.modules.flatMap((module) => module.lessonPlans);
	const course = edition.course.code;
	if (wantsExam) {
		const exam = plans.find((plan) => plan.isExam);
		return { ...NO_LESSONS, last, examUrl: exam ? libraryPlanUrl(course, exam.id) : null };
	}

	// The next the last filing chose, while the edition still has it; else the first not settled.
	const kept = request.nextLessonPlanId;
	const settled = settledPlans(plans, request);
	const plan =
		kept !== null && mayBeNext(plans, kept)
			? plans.find((p) => p.id === kept)!
			: (plansOutstanding(plans, settled)[0] ?? null);
	if (!plan) return { ...NO_LESSONS, last };

	const minimum = (plan.minimum ?? edition.defaultMinimum)?.position ?? null;
	const filed = await filedLessons(db, request.id);
	const next: NextLesson = {
		code: plan.code,
		title: plan.title,
		minutes: plan.time,
		repeat: earlierOn(plan, minimum, filed).repeat,
		outline: outlineTitles(plan.outline),
		resources: studentResources(plan),
		libraryUrl: libraryPlanUrl(course, plan.id)
	};
	return { ...NO_LESSONS, last, next };
}

/**
 * "Your training request": the request's steps with a line per lesson, from
 * `ownTimeline()` in `$lib/own-timeline`. The edition's lesson plans are
 * listed when `read` has one, else one Training step. Past the waitlist,
 * VATUSA's records fill in training with no lesson plan; when VATUSA can't be
 * read those lines are left out and nothing else.
 *
 * The rating exam step follows the rating the student holds now
 * (`heldRating()`): a holder who never sat the exam sees none.
 *
 * Each lesson carries its stored result and whether it was voided (`voided`);
 * the plans passed are the request's (`lessonPasses`), and the plans the
 * latest placing credited (`creditedPlanIds`) are given as credited.
 */
export async function ownTimelineSteps(
	env: Partial<Env> | undefined,
	db: Database,
	request: Pick<
		Enrollment,
		| 'id'
		| 'cid'
		| 'course'
		| 'status'
		| 'createdAt'
		| 'statusSince'
		| 'vatusaAssignedOn'
		| 'vatusaCompletedOn'
		| 'teacherAssignedOn'
		| 'reFailedOn'
		| 'reInstructor'
		| 'lessonPasses'
		| 'creditedPlanIds'
	>,
	read: OwnEdition,
	shown: { examiner: string | null; next: Pick<NextLesson, 'code'> | null },
	now: Date
): Promise<TimelineStep[]> {
	const plans =
		read.edition?.modules.flatMap((module) =>
			module.lessonPlans.map(({ id, code, title, isExam }) => ({ id, code, title, isExam }))
		) ?? null;

	const [lessons, records] = plans
		? await Promise.all([
				namedLessons(db, request.id),
				request.status === 'waitlist'
					? Promise.resolve(null)
					: readRecords(env, db, request.cid, now)
			])
		: [[], null];
	const held = await heldRating(db, request.cid);

	return ownTimeline({
		course: request.course,
		status: request.status,
		joinedOn: toFacilityDate(request.createdAt),
		vatusaAssignedOn: request.vatusaAssignedOn,
		vatusaCompletedOn: request.vatusaCompletedOn,
		teacherAssignedOn: request.teacherAssignedOn,
		reFailedOn: request.reFailedOn,
		// The day a closed request closed; an open one's steps don't read it.
		closedOn: request.statusSince ? toFacilityDate(request.statusSince) : null,
		examiner: shown.examiner,
		examinerNamed: Boolean(request.reInstructor?.trim()),
		heldRating: held,
		plans,
		lessons: lessons.map((lesson) => ({
			...lesson,
			code: lesson.planCode,
			title: lesson.planTitle,
			day: toFacilityDate(lesson.startedAt)
		})),
		passed: Object.keys(request.lessonPasses ?? {}),
		credited: request.creditedPlanIds ?? [],
		nextPlanId: plans?.find((plan) => plan.code === shown.next?.code)?.id ?? null,
		records
	});
}

/** The student's VATUSA records as the timeline reads them, or null when VATUSA can't be read. */
async function readRecords(
	env: Partial<Env> | undefined,
	db: Database,
	cid: string,
	now: Date
): Promise<TimelineRecord[] | null> {
	try {
		const records = await readTrainingRecords(env, cid, { now });
		// Records a gradesheet of theirs filed are its lessons, as `/records` decides.
		const sheets = await db
			.select({ id: gradesheetsTable.id, vatusaRecordId: gradesheetsTable.vatusaRecordId })
			.from(gradesheetsTable)
			.where(eq(gradesheetsTable.cid, cid));
		return records
			.filter((record) => !filedBy(record, sheets))
			.map((record) => ({
				id: record.id,
				facility: record.facility,
				day: recordFacilityDay(record),
				at: new Date(
					`${record.sessionDate.slice(0, 10)}T${record.sessionDate.slice(11, 19) || '00:00:00'}Z`
				),
				location: record.location,
				otsStatus: record.otsStatus
			}));
	} catch (error) {
		console.error("[training-tools] a student's training records could not be read", error);
		return null;
	}
}

async function readLast(db: Database, enrollmentId: string): Promise<LastLesson | null> {
	const lesson = await lastLesson(db, enrollmentId);
	if (!lesson) return null;
	const people = await getPeople(db);
	return {
		id: lesson.id,
		code: lesson.planCode,
		title: lesson.planTitle,
		on: lesson.startedAt,
		teacher: people.get(lesson.teacherCid)?.name ?? null,
		comments: lesson.generalComments.trim() || null,
		result: lesson.result
	};
}

/** The kept edition, or null when it can't be read: the CMS down with no copy, or not there. */
async function readEdition(
	env: Partial<Env> | undefined,
	db: Database,
	request: Pick<Enrollment, 'id' | 'editionId'>,
	now: Date
): Promise<CourseEdition | null> {
	try {
		const edition = await getKeptEdition(env, db, request, now);
		if (!edition) {
			console.error(
				'[training-tools] the CMS has no kept edition for a request',
				JSON.stringify({ enrollment: request.id, edition: request.editionId })
			);
		}
		return edition;
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error("[training-tools] a student's edition could not be read:", err.message);
		return null;
	}
}
