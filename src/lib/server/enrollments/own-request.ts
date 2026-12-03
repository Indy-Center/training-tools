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
import type { CourseEdition } from '$lib/server/cms/courseware';
import { filedLessons, lastLesson } from '$lib/server/lessons/gradesheets';
import { getPeople } from '$lib/server/roster';
import {
	findTeacherForStudent,
	type IdentityReads,
	type TeacherForStudent
} from '$lib/server/teachers';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { countingPasses, earlierOn, mayBeNext, plansOutstanding } from '$lib/passing';
import {
	NO_LESSONS,
	libraryPlanUrl,
	outlineTitles,
	studentResources,
	type LastLesson,
	type NextLesson,
	type OwnLessons
} from '$lib/own-request';
import { getKeptEdition } from './edition';

export type OwnRequestPeople = {
	teacher: TeacherForStudent | null;
	/** At the rating exam only. */
	examiner: TeacherForStudent | null;
};

/** The request's teacher, and at the rating exam its examiner, as the student sees them. */
export async function ownRequestPeople(
	db: Database,
	reads: IdentityReads,
	request: Pick<Enrollment, 'status' | 'teacher' | 'reInstructor'>
): Promise<OwnRequestPeople> {
	const [teacher, examiner] = await Promise.all([
		findTeacherForStudent(db, reads, request.teacher),
		request.status === 'rating-exam'
			? findTeacherForStudent(db, reads, request.reInstructor)
			: Promise.resolve(null)
	]);
	return { teacher, examiner };
}

/**
 * The student's lessons: the last filed, for a gradesheet student; at In
 * Training the next, while their gradesheets haven't ended; at the rating
 * exam, the exam's plan. The edition is read only for those two.
 */
export async function ownLessons(
	env: Partial<Env> | undefined,
	db: Database,
	request: Pick<
		Enrollment,
		'id' | 'status' | 'editionId' | 'gradesheetsEndedOn' | 'lessonPasses' | 'nextLessonPlanId'
	>,
	now: Date
): Promise<OwnLessons> {
	if (!isGradesheetStudent(request)) return NO_LESSONS;

	const last = await readLast(db, request.id);
	const wantsNext = request.status === 'in-training' && request.gradesheetsEndedOn === null;
	const wantsExam = request.status === 'rating-exam';
	if (!wantsNext && !wantsExam) return { ...NO_LESSONS, last };

	const edition = await readEdition(env, db, request, now);
	if (!edition) return { ...NO_LESSONS, last, unreadable: true };

	const plans = edition.modules.flatMap((module) => module.lessonPlans);
	const course = edition.course.code;
	if (wantsExam) {
		const exam = plans.find((plan) => plan.isExam);
		return { ...NO_LESSONS, last, examUrl: exam ? libraryPlanUrl(course, exam.id) : null };
	}

	// The next the last filing chose, while the edition still has it; else the first not passed.
	const kept = request.nextLessonPlanId;
	const settled = countingPasses(plans, Object.keys(request.lessonPasses ?? {}));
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
		comments: lesson.generalComments.trim() || null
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
