import { error, fail, type RequestEvent } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { CMS_UNREADABLE } from '$lib/gradesheets-switch';
import type { OwnLessons } from '$lib/own-request';
import { mayBeNext } from '$lib/passing';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import type { Database } from '$lib/server/db';
import type { CourseEdition } from '$lib/server/cms/courseware';
import {
	afterTrainingOptions,
	canCompleteTraining,
	holdsExamRating,
	NO_EXAM_FOR_A_HOLDER,
	type AfterTraining
} from '$lib/course-completion';
import { heldRating } from './held-rating';
import { examResultNote } from '$lib/exam-result';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { mayTeachLesson } from '$lib/lesson-setup';
import { trainingCompleteNote } from '$lib/mark-training-complete';
import {
	ASSIGNED_STATUSES,
	isTheirs,
	mayOpenRequest,
	type QualificationLevel
} from '$lib/teachers';
import { displayName } from '$lib/user';
import { canManageStudents, isTrainingAdmin } from '$lib/utils/permissions';
import type { Enrollment } from '$lib/db/schema/enrollments';
import { requireRole, requireSession } from '$lib/server/guards';
import { toFacilityDate } from '$lib/server/jira/progress';
import {
	INITIALS_UNAVAILABLE,
	getActiveTeacher,
	getCurrentQualifications,
	readActiveTeacher,
	requestReads,
	type IdentityReads
} from '$lib/server/teachers';
import { discardOpenDraft, openDraftsOf, teacherDrafts } from '$lib/server/lessons/drafts';
import { tellLessonDiscarded } from '$lib/server/lessons/told';
import { getPeople } from '$lib/server/roster';
import { logOnRequest, logRequestEvent } from '$lib/server/activity';
import {
	claimExam,
	completeExam,
	completeTraining,
	courseEndRefusal,
	failExam,
	getEnrollment,
	NOT_YOURS,
	releaseExam,
	type FlowResult,
	type TeacherActor
} from './completion';
import { allowExaminer } from './allow-examiner';
import { examRefusal, mayClaimExam, mayRecordExam, mayReleaseExam } from './examiners';
import {
	CANT_TELL,
	readAllSavedShares,
	readSavedShares,
	type TrainingShares
} from './training-share';
import { ownEdition, ownLessons } from './own-request';
import { editionToPlaceOn, placeStudent } from './placing';
import { isPlaceable } from '$lib/placing';
import { actingOnSheet, requestActions } from './request-actions';
import { staffOffers } from '$lib/staff-actions';
import { AVAILABILITY_CLOSED, saveAvailability, type AvailabilityActor } from './availability';

/**
 * What a person may do to a student's request, and the doing of it: the one
 * place every page that offers actions on a student asks (decisions/0049: a
 * student's page and their `/teach` row share one set of actions and rules).
 *
 * - **A teacher:** `teacherOnRequest()` says whether they may open a
 *   student's request page; `teacherOffers()` which actions their row or that
 *   page shows, given where the student stands (`courseStanding()`,
 *   for the assigned teacher's row); `examListed()` and `teachesAnother()`
 *   which students a list holds. `teacherActions` carries the actions out, each asking the
 *   step's own rule again (`completion.ts`), since a form action runs before
 *   any load. A route spreads them into its `actions`.
 * - **Staff:** `staffOffers()` says which of staff's actions a request's
 *   stage allows (`$lib/staff-actions`, pure; none at Audit), and
 *   `staffLessons()` what a sheet row shows of a gradesheet student's lessons.
 *   `staffActions` carries them out (`request-actions.ts`, and Change next
 *   lesson, Place and Discard the open lesson here), each refusing by
 *   `staffRefusal()` first; shared by the waitlist and a request's page.
 *   `openLessons()` is what a training admin sees of the lessons open on it.
 *
 * Who may teach a course is `teachRefusal()` in `$lib/teachers`, shared with
 * giving a student a teacher; who may examine is `examiners.ts`.
 */

/** What the rules read of a student's request. */
export type StudentRequest = Pick<
	Enrollment,
	| 'id'
	| 'cid'
	| 'course'
	| 'status'
	| 'teacher'
	| 'teacherCid'
	| 'reInstructor'
	| 'reInstructorCid'
	| 'editionId'
	| 'gradesheetsEndedOn'
	| 'withdrawnAt'
> &
	Partial<Pick<Enrollment, 'allowedExaminers'>>;

/** A teacher on the roster, as the rules read them. */
export type ActingTeacher = {
	cid: string;
	initials: string | null;
	status: string;
	removedAt: Date | null;
};

/** Their qualifications, by course code. */
export type Levels = ReadonlyMap<string, QualificationLevel>;

/** The lesson this teacher has open for the student, if any. */
export type OpenDraft = { id: string; planCode: string | null };

/**
 * Where the student stands in their course, as `courseStanding()` reads it:
 * what Mark training complete and Change next lesson wait on.
 */
export type RequestStanding = {
	/** The end of the course's rule is met: `courseEndRefusal()` has nothing to say. */
	courseEnds: boolean;
	/**
	 * The student's next lesson plan by code, as they see it. Null when there is
	 * none (every lesson plan passed: the exam is next), or it can't be read.
	 */
	next: string | null;
};

/** A standing not read: nothing that waits on it is offered. */
export const UNREAD: RequestStanding = { courseEnds: false, next: null };

/** The actions a teacher is offered on one student's request. */
export type TeacherOffers = {
	/** Teach: start a lesson (`/teach/lesson/new`). */
	teach: boolean;
	/** Resume the lesson they have open for the student, in place of Teach. */
	resume: { id: string; code: string | null } | null;
	/** Change next lesson: the assigned teacher, at In Training, while the next is not the exam. */
	changeNext: boolean;
	/** File training report (`/teach/report/[id]`): `reportRole()` is not null. */
	report: boolean;
	/** Mark training complete, and where it may lead; null when not offered. */
	completeTraining: AfterTraining[] | null;
	/** Claim the rating exam. */
	claim: boolean;
	/**
	 * Why an evaluator may not claim an exam nobody has claimed, when it is the
	 * 40% rule: "You gave 45% of their training, so you can't examine." Null
	 * otherwise.
	 */
	claimRefused: string | null;
	/** Passed and Not passed: the examiner on the card. */
	result: boolean;
	/** Release this exam: the examiner on the card (`mayReleaseExam()`). */
	release: boolean;
	/** VATUSA's evaluation form: the examiner on the card, as for the result. */
	evaluation: boolean;
};

/**
 * Whether this teacher may change the student's next lesson: their assigned
 * teacher, at In Training, while there is a next that is not the exam.
 */
function mayChangeNext(
	request: StudentRequest,
	teacher: Parameters<typeof canCompleteTraining>[1],
	standing: RequestStanding
) {
	return canCompleteTraining(request, teacher) && standing.next !== null;
}

/** A lesson plan Change next lesson offers. */
export type PlanChoice = { id: string; code: string; title: string };

/** `RequestStanding`, with what a row shows of it. */
export type CourseStanding = RequestStanding & {
	/** The last lesson filed and the next, as the student sees them (`ownLessons()`). */
	lessons: OwnLessons;
	/** Change next lesson's choices: every lesson plan of the kept edition that is not an exam. */
	choices: PlanChoice[];
	/** The kept edition couldn't be read (the CMS down, with no copy). */
	unreadable: boolean;
};

/**
 * Where a student stands in their course, for `teacherOffers()`: whether it
 * may end (`courseEndRefusal()`), and their next lesson plan as they see it.
 * A student without gradesheets reads nothing from the CMS: their course
 * ends as it always has, and they have no next.
 */
export async function courseStanding(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	now: Date
): Promise<CourseStanding> {
	const read = await ownEdition(env, db, enrollment, now);
	const [refusal, lessons] = await Promise.all([
		courseEndRefusal(env, db, enrollment, now),
		ownLessons(db, enrollment, read)
	]);
	return {
		courseEnds: refusal === null,
		next: lessons.next?.code ?? null,
		lessons,
		choices: planChoices(read.edition?.modules.flatMap((module) => module.lessonPlans) ?? []),
		unreadable: lessons.unreadable
	};
}

/** In what capacity a teacher files a training report on a student. */
export type ReportRole = 'teacher' | 'examiner' | 'cover';

/**
 * Whether, and as whom, this teacher may file a training report on a student's
 * request: for a student at In Training, Rating Exam or Needs CATP, never
 * themselves, as the assigned teacher or the examiner on the card, or as a
 * cover (`mayOpenRequest`: any active teacher qualified on the course, any
 * teacher for Custom Training). Null when they may not. A cover's report ends
 * nothing and gives no exam result: the form is the same, and `checkReport`
 * refuses what the page didn't offer them.
 */
export function reportRole(
	request: StudentRequest,
	teacher: Pick<ActingTeacher, 'cid' | 'initials' | 'status' | 'removedAt'>,
	levels: Levels
): ReportRole | null {
	if (request.cid === teacher.cid) return null;
	if (!(ASSIGNED_STATUSES as readonly string[]).includes(request.status)) return null;
	if (isTheirs(request, 'teacher', teacher)) return 'teacher';
	if (isTheirs(request, 'examiner', teacher)) return 'examiner';
	return mayOpenRequest(request, teacher, levels) ? 'cover' : null;
}

/**
 * The actions a teacher is offered on a student's request. Resume whenever
 * they have a lesson open for the student, whatever has changed since it was
 * started; otherwise Teach when they may teach the student a lesson
 * (`mayTeachLesson`: the assigned teacher, or anyone covering). Mark training
 * complete and Change next lesson wait on the student's `standing`, from
 * `courseStanding()`; neither is offered without it. Where Mark training
 * complete leads depends on the rating the student holds (`held`, from
 * `heldRating()`), so whoever gives a standing gives that too.
 *
 * Who may record the exam is decided here and nowhere else: `result` (Passed
 * and Not passed) and `evaluation` are `mayRecordExam()`'s answer, the
 * request's examiner who evaluates the course or was allowed for this exam.
 * A page shows what this returns and decides nothing about it.
 */
export async function teacherOffers(
	request: StudentRequest,
	teacher: ActingTeacher,
	levels: Levels,
	shares: TrainingShares,
	draft: OpenDraft | null = null,
	standing: RequestStanding = UNREAD,
	held: number | null = null
): Promise<TeacherOffers> {
	const result = (await mayRecordExam(request, teacher, levels, shares)).ok;
	const claim = await mayClaimExam(request, teacher, levels, shares);
	return {
		teach: !draft && mayTeachLesson(request, teacher, levels),
		resume: draft ? { id: draft.id, code: draft.planCode } : null,
		changeNext: mayChangeNext(request, teacher, standing),
		report: reportRole(request, teacher, levels) !== null,
		completeTraining:
			canCompleteTraining(request, teacher) && standing.courseEnds
				? afterTrainingOptions(request.course, held)
				: null,
		claim: claim.ok,
		claimRefused: examRefusal(claim),
		result,
		release: mayReleaseExam(request, { admin: false, teacher }).ok,
		evaluation: result
	};
}

/**
 * Whether staff on a request's page (`training:students:manage`) are offered
 * Release this exam: a training admin on any claimed exam, anyone else only as
 * the examiner the card names (`mayReleaseExam()`, as `/teach` asks it).
 * Identity is asked for their initials only when they aren't an admin.
 */
export async function staffMayRelease(
	db: Database,
	reads: IdentityReads,
	session: { user: { cid: string }; roles: string[] },
	enrollment: Pick<StudentRequest, 'status' | 'reInstructor' | 'reInstructorCid'>
): Promise<boolean> {
	const admin = isTrainingAdmin(session.roles);
	// Only whose claim it is waits on the teacher they are.
	const unread = mayReleaseExam(enrollment, { admin, teacher: null });
	if (unread.ok || unread.reason !== 'someone-else') return unread.ok;
	const { teacher } = await readActiveTeacher(db, reads, session.user.cid);
	return mayReleaseExam(enrollment, { admin, teacher }).ok;
}

/**
 * Whether a training report offers this teacher the exam's result: the
 * examiner on the card, as `teacherOffers()`'s `result`, by the saved shares;
 * and, when the 40% rule alone keeps them from it, why (`examRefusal()`).
 * Giving it reads them live again (`completeExam()`, `failExam()`).
 */
export async function reportResult(
	db: Database,
	request: StudentRequest,
	teacher: Pick<ActingTeacher, 'cid' | 'initials'>,
	levels: Levels
): Promise<{ gives: boolean; refused: string | null }> {
	const { shares } = await readSavedShares(db, request);
	const answer = await mayRecordExam(request, teacher, levels, shares);
	return { gives: answer.ok, refused: examRefusal(answer) };
}

/**
 * The qualifications of a teacher who may open this request's page
 * (`mayOpenRequest`), or null when they may not. Identity isn't asked.
 */
async function openingLevels(
	db: Database,
	viewerCid: string,
	enrollment: Enrollment
): Promise<Levels | null> {
	const teacher = await getActiveTeacher(db, viewerCid);
	if (!teacher) return null;
	const levels: Levels = new Map(
		(await getCurrentQualifications(db, teacher.cid)).map((row) => [row.code, row.level])
	);
	return mayOpenRequest(enrollment, teacher, levels) ? levels : null;
}

/**
 * Whether this person may open a student's request page: staff who manage
 * students (`training:students:manage`, or a training admin) any, a teacher
 * one `mayOpenRequest` lets them. What a student's name links to, where a page
 * offers the link, and what the page's own load asks.
 */
export async function mayOpenRequestPage(
	db: Database,
	session: { user: { cid: string }; roles: string[] },
	enrollment: Enrollment
): Promise<boolean> {
	if (!enrollment.jiraIssueKey) return false;
	if (canManageStudents(session.roles)) return true;
	return (await openingLevels(db, session.user.cid, enrollment)) !== null;
}

/** Who has a request's page and its report open: staff who manage students, or a teacher on it. */
export type RequestPageOpener =
	{ staff: true; teacher: null } | { staff: false; teacher: TeacherOnRequest };

/**
 * The gate of a request's page (`/students/[cid]/enrollments/[key]`) and of
 * its report (`…/report`), one check for both: staff who manage students, even
 * if they also teach the student; otherwise a teacher `teacherOnRequest()`
 * lets in, with what it offers them. Null for anyone else, whom both answer
 * with a 404.
 */
export async function openRequestPage(
	env: Partial<Env> | undefined,
	db: Database,
	reads: IdentityReads,
	session: { user: { cid: string }; roles: string[] },
	enrollment: Enrollment,
	now: Date
): Promise<RequestPageOpener | null> {
	if (!(await mayOpenRequestPage(db, session, enrollment))) return null;
	if (canManageStudents(session.roles)) return { staff: true, teacher: null };
	const teacher = await teacherOnRequest(env, db, reads, session.user.cid, enrollment, now);
	return teacher ? { staff: false, teacher } : null;
}

/** What a student's request page offers the teacher looking at it: `/teach`'s row, by the same rules. */
export type TeacherOnRequest = {
	offer: TeacherOffers;
	/** Change next lesson's lesson plans. */
	choices: PlanChoice[];
	/** The student's next lesson plan, by code: chosen first in Change next lesson. */
	nextCode: string | null;
	/** Edit availability and contact: the assigned teacher, at the statuses staff may edit them. */
	editsAvailability: boolean;
};

/**
 * Whether this person may edit the student's availability and contact from
 * their request's page: a training admin, or the request's assigned teacher,
 * while `staffOffers()` allows availability at its stage.
 */
export function mayEditAvailabilityAndContact(
	request: StudentRequest,
	who: { admin: boolean; teacher: ActingTeacher | null }
): boolean {
	if (!staffOffers(request).editAvailability) return false;
	return who.admin || (who.teacher !== null && isTheirs(request, 'teacher', who.teacher));
}

/**
 * `mayEditAvailabilityAndContact()` for whoever is signed in: a training admin,
 * or anyone else (staff who manage students included) as the active teacher
 * they are, by their initials. What the page offers and the save allows alike.
 */
export async function sessionMayEditAvailability(
	db: Database,
	reads: IdentityReads,
	session: { user: { cid: string }; roles: string[] },
	request: StudentRequest
): Promise<boolean> {
	const admin = isTrainingAdmin(session.roles);
	if (admin || !staffOffers(request).editAvailability) {
		return mayEditAvailabilityAndContact(request, { admin, teacher: null });
	}
	const { teacher } = await readActiveTeacher(db, reads, session.user.cid);
	return mayEditAvailabilityAndContact(request, { admin, teacher });
}

/**
 * A teacher on a student's request page (`/students/[cid]/enrollments/[key]`):
 * null when they may not open it, which is `mayOpenRequest` (an active teacher
 * qualified on the course, for a student at In Training, Needs CATP or Rating
 * Exam who isn't themselves, on a request not withdrawn); otherwise the
 * actions `teacherOffers()` gives them, as on their `/teach` row.
 */
export async function teacherOnRequest(
	env: Partial<Env> | undefined,
	db: Database,
	reads: IdentityReads,
	viewerCid: string,
	enrollment: Enrollment,
	now: Date
): Promise<TeacherOnRequest | null> {
	const levels = await openingLevels(db, viewerCid, enrollment);
	if (!levels) return null;
	// Their initials, which say whether the card is theirs where it holds no CID.
	const { teacher } = await readActiveTeacher(db, reads, viewerCid);
	if (!teacher) return null;

	const [drafts, standing, saved, held] = await Promise.all([
		teacherDrafts(db, teacher.cid),
		courseStanding(env, db, enrollment, now),
		readSavedShares(db, enrollment),
		heldRating(db, enrollment.cid)
	]);
	const draft = drafts.find((row) => row.enrollmentId === enrollment.id) ?? null;
	return {
		offer: await teacherOffers(enrollment, teacher, levels, saved.shares, draft, standing, held),
		choices: standing.choices,
		nextCode: standing.next,
		editsAvailability: mayEditAvailabilityAndContact(enrollment, { admin: false, teacher })
	};
}

/**
 * Whether `/teach`'s Rating exams lists a student at Rating Exam: an exam this
 * teacher could claim, one nobody has claimed that the 40% rule alone keeps
 * them from (their row says why), or one they have claimed and may record.
 * Their own student's too, by the same rule (`mayExamine()`), so it shows
 * under Your students and here. `shares` are the saved ones (`listedShares()`).
 */
export async function examListed(
	request: StudentRequest,
	teacher: ActingTeacher,
	levels: Levels,
	shares: TrainingShares
): Promise<boolean> {
	if (request.status !== 'rating-exam') return false;
	if ((await mayRecordExam(request, teacher, levels, shares)).ok) return true;
	if (request.reInstructor) return false;
	// One they may claim, or may not by the 40% alone: their row says why.
	const claim = await mayClaimExam(request, teacher, levels, shares);
	return claim.ok || examRefusal(claim) !== null;
}

/**
 * The shares the CTRS read-back last saved, for a list of students: what
 * `/teach`'s lists and a request's page judge the claim and the result by
 * (the live checks are the steps' own, `completion.ts`). Can't tell for a
 * request with none saved.
 */
export async function listedShares(
	db: Database
): Promise<(request: { id: string }) => TrainingShares> {
	const saved = await readAllSavedShares(db);
	return (request) => saved.get(request.id) ?? CANT_TELL;
}

/**
 * Whether a lesson this teacher has open is a cover: the student is not
 * theirs (`isTheirs()`), so `/teach` lists it apart.
 */
export function isCover(
	request: Pick<StudentRequest, 'teacher' | 'teacherCid'>,
	teacher: ActingTeacher
): boolean {
	return !isTheirs(request, 'teacher', teacher);
}

/**
 * Whether Teach another student lists a student for this teacher: one they
 * may teach a lesson (`mayTeachLesson`: a gradesheet student at In Training or
 * Rating Exam, on a course they may teach, never themselves) who is not
 * already their own.
 */
export function teachesAnother(
	request: StudentRequest,
	teacher: ActingTeacher,
	levels: Levels
): boolean {
	return mayTeachLesson(request, teacher, levels) && isCover(request, teacher);
}

/**
 * Whether Teach another student lists a student for this teacher: those they
 * may teach (`teachesAnother`), and a gradesheet student at Needs CATP they may
 * open (`mayOpenRequest`) who is not their own, whose request page they cover.
 * A Needs CATP student's gradesheets have ended, so no lesson is offered.
 */
export function listsAnother(
	request: StudentRequest,
	teacher: ActingTeacher,
	levels: Levels
): boolean {
	if (teachesAnother(request, teacher, levels)) return true;
	return (
		request.status === 'needs-catp' &&
		isGradesheetStudent(request) &&
		isCover(request, teacher) &&
		mayOpenRequest(request, teacher, levels)
	);
}

type Event = Pick<RequestEvent, 'locals' | 'request' | 'platform'>;

/**
 * Who is acting, and on which request. A form action runs before any load, so
 * being a teacher is checked again here; whether **this** teacher may take
 * **this** step is the step's own check (`completion.ts`), refused as a 403.
 */
async function acting(event: Event) {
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

/** A teacher's buttons date the card with the day they are pressed. */
const today = () => toFacilityDate(new Date());

/**
 * A teacher's actions on a student's request, each posting the request's `id`.
 * Answers are `{ flowDone }`, or a failure with `{ flowError }`.
 */
export const teacherActions = {
	/** The assigned teacher: the card is dated, and moves on. */
	completeTraining: async (event: Event) => {
		const { actor, unavailable, enrollment, form } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });

		// Only a course with a choice sends one; anything it does not allow is
		// refused, so a standard course cannot be steered past its exam from here.
		const next = form.get('next');
		const held = await heldRating(event.locals.db, enrollment.cid);
		const options = afterTrainingOptions(enrollment.course, held);
		const to = options.find((option) => option === next);
		// Not theirs at all is the 403 the step would give, before the choice is judged.
		if (next !== null && !to) {
			if (!canCompleteTraining(enrollment, actor)) return fail(403, { flowError: NOT_YOURS });
			// The page they chose on was read before the student earned the rating.
			const holder = next === 'rating-exam' && holdsExamRating(enrollment.course, held);
			return fail(400, { flowError: holder ? NO_EXAM_FOR_A_HOLDER : NOT_YOURS });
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

	/**
	 * The assigned teacher sets the student's next lesson plan, which the
	 * student sees: any of the edition's that is not an exam. Whoever set it
	 * before, the last save wins. The card is not touched.
	 */
	changeNext: async (event: Event) => {
		const { actor, unavailable, enrollment, form } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });
		// Not theirs at all is refused before the CMS is asked anything.
		if (!canCompleteTraining(enrollment, actor)) return fail(403, { flowError: NOT_YOURS });

		const standing = await courseStanding(
			event.platform?.env,
			event.locals.db,
			enrollment,
			new Date()
		);
		if (standing.unreadable) return fail(503, { flowError: CMS_UNREADABLE });
		if (!mayChangeNext(enrollment, actor, standing)) return fail(403, { flowError: NOT_YOURS });

		const plan = standing.choices.find((choice) => choice.id === form.get('plan'));
		if (!plan) return fail(400, { flowError: NOT_YOURS });

		await event.locals.db
			.update(enrollmentsTable)
			.set({ nextLessonPlanId: plan.id })
			.where(eq(enrollmentsTable.id, enrollment.id));
		await logOnRequest(event.locals.db, enrollment, 'request.next-lesson', {
			to: `${plan.code} ${plan.title}`
		});
		return {
			flowDone: `${enrollment.submittedName}’s next lesson is ${plan.code} ${plan.title}. They see it on their page.`
		};
	},

	/** An evaluator on the course claims the exam: they go on the card. */
	claimExam: async (event: Event) => {
		const { actor, unavailable, enrollment } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });

		const result = await claimExam(event.locals.db, event.platform?.env, enrollment, actor);
		return finish(result, 'Exam claimed', enrollment);
	},

	/**
	 * The examiner on the card, or a training admin, releases the claim with a
	 * `reason` (`releaseExam()`): a training admin needn't teach, so this is
	 * not `acting()`. A missing reason answers `{ releaseError }`, for the
	 * dialog's field; every other refusal `{ flowError }`.
	 */
	releaseExam: async (event: Event) => {
		const session = requireSession(event.locals);
		const admin = isTrainingAdmin(session.roles);
		const { teacher, unavailable } = admin
			? { teacher: null, unavailable: false }
			: await readActiveTeacher(event.locals.db, requestReads(event), session.user.cid);
		if (!admin && !teacher) error(403, 'Only teachers can do this.');
		if (unavailable) return unreadable();

		const form = await event.request.formData();
		const id = form.get('id');
		const enrollment =
			typeof id === 'string' && id ? await getEnrollment(event.locals.db, id) : null;
		if (!enrollment) return fail(404, { flowError: GONE });

		const reason = form.get('reason');
		const result = await releaseExam(
			event.locals.db,
			event.platform?.env,
			enrollment,
			{
				cid: session.user.cid,
				initials: teacher?.initials ?? null,
				name: displayName(session.user),
				admin
			},
			typeof reason === 'string' ? reason : ''
		);
		if (!result.ok && result.field === 'reason') {
			return fail(400, { releaseError: result.message });
		}
		return finish(result, 'Exam released', enrollment);
	},

	/** The examiner on the card, after a pass: the exam is dated, and the card moves on. */
	completeExam: async (event: Event) => {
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
	failExam: async (event: Event) => {
		const { actor, unavailable, enrollment } = await acting(event);
		if (unavailable) return unreadable();
		if (!enrollment) return fail(404, { flowError: GONE });

		const result = await failExam(event.locals.db, event.platform?.env, enrollment, actor, {
			comment: examResultNote('not-passed', actor.name)
		});
		return finish(result, 'Rating exam marked not passed', enrollment);
	}
};

export { AT_AUDIT, staffOffers, staffRefusal, type StaffOffers } from '$lib/staff-actions';

/**
 * Edit availability and contact, for a training admin and the request's
 * assigned teacher. Answers `{ sheetDone }`, or a failure with
 * `{ availabilityError }` (the dialog's): anyone else, and a stage that does
 * not allow it, is a 404.
 */
export const availabilityActions = {
	editAvailabilityAndContact: async (event: Event) => {
		const session = requireSession(event.locals);
		const form = await event.request.formData();
		const id = form.get('id');
		const refused = () => fail(404, { availabilityError: AVAILABILITY_CLOSED });

		const enrollment =
			typeof id === 'string' && id ? await getEnrollment(event.locals.db, id) : null;
		if (!enrollment) return refused();

		const admin = isTrainingAdmin(session.roles);
		if (
			!(await sessionMayEditAvailability(event.locals.db, requestReads(event), session, enrollment))
		) {
			return refused();
		}

		const name = displayName(session.user);
		const actor: AvailabilityActor = {
			kind: admin ? 'admin' : 'teacher',
			name,
			cid: session.user.cid
		};
		const result = await saveAvailability(
			event.locals.db,
			event.platform?.env,
			enrollment,
			form.get('availability'),
			actor,
			requestReads(event),
			form.get('notificationPreference')
		);
		if (!result.ok) return fail(result.status, { availabilityError: result.message });

		return { sheetDone: `Saved ${enrollment.submittedName}’s availability and contact.` };
	}
};

/** What a row of the staff sheet shows of a gradesheet student's lessons. */
export type StaffLessons = {
	/** The next lesson plan as the student sees it, and whether it is a repeat; null shows the status. */
	lesson: { code: string; repeat: boolean } | null;
	/** Change next lesson's choices: every lesson plan of the kept edition that is not an exam. */
	choices: PlanChoice[];
};

const NO_STAFF_LESSONS: StaffLessons = { lesson: null, choices: [] };

/**
 * The lesson a student is on, for the staff sheet, and the lesson plans staff
 * may set as next. Read only where Change next lesson is offered
 * (`staffOffers()`): a gradesheet student in training. Nothing while the
 * edition can't be read; the row shows the status instead.
 */
export async function staffLessons(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	now: Date
): Promise<StaffLessons> {
	if (!staffOffers(enrollment).changeNextLesson) return NO_STAFF_LESSONS;
	const read = await ownEdition(env, db, enrollment, now);
	if (!read.edition) return NO_STAFF_LESSONS;
	const lessons = await ownLessons(db, enrollment, read);
	return {
		lesson: lessons.next ? { code: lessons.next.code, repeat: lessons.next.repeat } : null,
		choices: planChoices(read.edition.modules.flatMap((module) => module.lessonPlans))
	};
}

/** What Place at a lesson plan offers: the plans to place at, and the revision the form carries. */
export type StaffPlacing = {
	choices: PlanChoice[];
	revision: number;
	/** The plan the latest placing was at, by code, which Start at begins on; null if never placed. */
	placedCode: string | null;
};

/**
 * Place at a lesson plan, where it is offered: the request's stage allows it
 * (`staffOffers()`), and the edition it would be placed on (kept, else the
 * course's current one) reads and has a number on every grade point
 * (`isPlaceable()`). Null otherwise, and while the edition can't be read.
 * Every lesson plan of that edition but an exam may be chosen.
 */
export async function staffPlacing(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	now: Date
): Promise<StaffPlacing | null> {
	if (!staffOffers(enrollment).place) return null;
	const read = await editionToPlaceOn(env, db, enrollment, now);
	if (!read?.edition || !isPlaceable(read.edition)) return null;
	const plans = read.edition.modules.flatMap((module) => module.lessonPlans);
	return {
		choices: planChoices(plans),
		revision: enrollment.revision,
		placedCode: plans.find((plan) => plan.id === enrollment.placedPlanId)?.code ?? null
	};
}

/** The lesson plans that may be set as next (`mayBeNext()`), as a menu offers them. */
function planChoices(
	plans: readonly CourseEdition['modules'][number]['lessonPlans'][number][]
): PlanChoice[] {
	return plans
		.filter((plan) => mayBeNext(plans, plan.id))
		.map(({ id, code, title }) => ({ id, code, title }));
}

/**
 * Staff's actions on an open request: the VATUSA course, the teacher, the
 * next lesson, placing, withdrawing, removing and keeping in line, and
 * discarding an open lesson. Each checks `training:students:manage` itself
 * (discarding, `training:admin`), then the request's stage
 * (`staffRefusal()`); at Audit every one is refused.
 */
export const staffActions = {
	...requestActions,

	/**
	 * Staff set a gradesheet student's next lesson plan: any of the kept
	 * edition's that is not an exam, even once every plan is passed. The
	 * student sees it; neither they nor their teacher is messaged, and the card
	 * is not touched.
	 */
	changeNextLesson: async (event: Event) => {
		const acted = await actingOnSheet(event, 'changeNextLesson');
		if (acted.refused) return fail(acted.refused.status, { sheetError: acted.refused.message });
		const { form, enrollment } = acted;

		const read = await ownEdition(event.platform?.env, event.locals.db, enrollment, new Date());
		if (!read.edition) return fail(503, { sheetError: CMS_UNREADABLE });

		const plans = read.edition.modules.flatMap((module) => module.lessonPlans);
		const plan = planChoices(plans).find((choice) => choice.id === form.get('plan'));
		if (!plan) return fail(400, { sheetError: 'Choose a lesson plan that is not the exam.' });

		await event.locals.db
			.update(enrollmentsTable)
			.set({ nextLessonPlanId: plan.id })
			.where(eq(enrollmentsTable.id, enrollment.id));
		await logOnRequest(event.locals.db, enrollment, 'request.next-lesson', {
			to: `${plan.code} ${plan.title}`
		});
		return {
			sheetDone: `${enrollment.submittedName}’s next lesson is ${plan.code} ${plan.title}. They see it on their page.`
		};
	},

	/**
	 * Staff place a student at a lesson plan, with a reason (`placeStudent()`):
	 * the plans before it are credited, and it becomes next. The form carries
	 * the request's `revision` as the page read it; an older one is refused.
	 */
	place: async (event: Event) => {
		const acted = await actingOnSheet(event, 'place');
		if (acted.refused) return fail(acted.refused.status, { sheetError: acted.refused.message });
		const { by, byCid, form, enrollment } = acted;

		const plan = form.get('plan');
		const why = form.get('why');
		const revision = Number(form.get('revision') || NaN);
		const result = await placeStudent(event.platform?.env, event.locals.db, enrollment, {
			planId: typeof plan === 'string' ? plan : '',
			reason: typeof why === 'string' ? why : '',
			revision: Number.isInteger(revision) ? revision : null,
			by: { cid: byCid, name: by },
			now: new Date()
		});
		if (!result.ok) return fail(result.status, { sheetError: result.message });
		return {
			sheetDone: `${enrollment.submittedName} is placed at ${result.plan.code} ${result.plan.title}. The lesson plans before it are credited.`
		};
	},

	/**
	 * A training admin allows one teacher to examine this request's exam
	 * (`allowExaminer()`), confirming the Deputy Director Training Services
	 * approved it: `teacher`, a CID, and `approved`, the confirmation.
	 */
	allowExaminer: async (event: Event) => {
		const session = event.locals.session;
		if (!session || !isTrainingAdmin(session.roles)) {
			return fail(403, { sheetError: 'Only a training admin can allow an examiner.' });
		}
		const acted = await actingOnSheet(event, 'allowExaminer');
		if (acted.refused) return fail(acted.refused.status, { sheetError: acted.refused.message });
		const { by, byCid, form, enrollment } = acted;

		const teacher = form.get('teacher');
		const result = await allowExaminer(
			event.platform?.env,
			event.locals.db,
			requestReads(event),
			enrollment,
			{
				teacherCid: typeof teacher === 'string' ? teacher : '',
				confirmed: Boolean(form.get('approved')),
				by: { cid: byCid, name: by },
				now: new Date()
			}
		);
		if (!result.ok) return fail(result.status, { sheetError: result.message });
		return {
			sheetDone: `${result.teacher} may examine ${enrollment.submittedName} for this exam. It’s logged on the card.`
		};
	},

	/**
	 * A training admin discards a teacher's open lesson on the request
	 * (`lesson`, the draft's id): deleted, nothing kept, and its teacher told.
	 * It goes by the lesson, not its revision: the admin sees only its plan and
	 * teacher, which a save never changes, so nothing they saw can be stale.
	 * One filed or discarded meanwhile is refused.
	 */
	discardLesson: async (event: Event) => {
		requireRole(event.locals, isTrainingAdmin);
		const acted = await actingOnSheet(event, 'discardLesson');
		if (acted.refused) return fail(acted.refused.status, { sheetError: acted.refused.message });
		const { by, byCid, form, enrollment } = acted;

		const lesson = form.get('lesson');
		const draft =
			typeof lesson === 'string' && lesson
				? await discardOpenDraft(event.locals.db, lesson, enrollment.id)
				: null;
		if (!draft) return fail(404, { sheetError: LESSON_GONE });

		const teacher =
			(await getPeople(event.locals.db)).get(draft.teacherCid)?.name ?? draft.teacherCid;
		await logRequestEvent(event.locals.db, {
			cid: enrollment.cid,
			event: 'lesson.discarded',
			actor: byCid,
			note: `${draft.planAsStarted?.plan?.code ?? 'No plan'}, ${teacher}'s lesson`
		});

		const told = await tellLessonDiscarded(
			event.locals.db,
			event.platform?.env,
			draft,
			enrollment,
			{
				cid: byCid,
				name: by
			}
		);
		const done = `The open lesson for ${enrollment.submittedName} is discarded`;
		if (told === null) return { sheetDone: `${done}.` };
		return {
			sheetDone:
				told === 'sent'
					? `${done}, and ${teacher} has been told.`
					: `${done}, but ${teacher} couldn’t be told.`
		};
	}
};

/** Discarding an open lesson that is no longer open. */
export const LESSON_GONE = 'That lesson has been filed or discarded. Reload the page.';

/** An open lesson as a training admin sees it on the request's page: its plan by code, and its teacher. */
export type OpenLesson = { id: string; code: string | null; teacher: string };

/**
 * The request's open lessons for a training admin, oldest first: each one's
 * lesson plan (as started, else by `codeOf` from the kept edition) and
 * teacher, never its content.
 */
export async function openLessons(
	db: Database,
	enrollment: Pick<Enrollment, 'id'>,
	people: ReadonlyMap<string, { name: string }>,
	codeOf: (planId: string) => string | null
): Promise<OpenLesson[]> {
	return (await openDraftsOf(db, enrollment.id)).map((draft) => ({
		id: draft.id,
		code: draft.planCode ?? codeOf(draft.planId),
		teacher: people.get(draft.teacherCid)?.name ?? draft.teacherCid
	}));
}
