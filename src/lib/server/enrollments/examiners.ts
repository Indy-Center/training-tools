import { findCourse } from '$lib/courses';
import { findTeacher, isTheirs, type QualificationLevel } from '$lib/teachers';
import { readTeachers, type IdentityReads } from '$lib/server/teachers';
import { getPeople } from '$lib/server/roster';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import type { RecordsEnv } from '$lib/server/vatusa-records';
import {
	examinerShare,
	readTrainingShares,
	shareText,
	type ShareRequest,
	type TrainingShares
} from './training-share';

/**
 * The one place that answers "may this teacher examine this student?".
 *
 * Asked wherever an examiner is named or acts: who the exam post pings,
 * `/teach`'s exam list, the claim, the result, Edit card's examiner and the
 * CTRS read-back's exam half. Each caller hands in the request's shares
 * (`./training-share.ts`), read live or saved as its place reads them; none
 * works a share out itself.
 *
 * The exam is an independent check of the training (decisions/0049, VATUSA's
 * 40% rule): a teacher who gave more than 40% of the student's training for
 * the rating never examines them, whatever they are qualified for and whoever
 * is on the card. Where the shares can't be told, the assigned teacher may
 * not and everyone else may. A teacher a training admin allowed for this exam
 * (`allow-examiner.ts`, `exam.allowedExaminers`) passes whatever their share.
 * That is stated here and nowhere else.
 */

/**
 * Forget a request's allowed examiners (`./allow-examiner.ts`): its card left
 * Rating Exam, so the allowance for that exam is over.
 */
export async function clearAllowedExaminers(db: Database, enrollmentId: string): Promise<void> {
	await db
		.update(enrollmentsTable)
		.set({ allowedExaminers: null })
		.where(eq(enrollmentsTable.id, enrollmentId));
}

/** What the rule needs of the request: its student, its course and its teacher value. */
export type ExamFacts = {
	/** The student's CID. */
	cid: string;
	course: string;
	/** The card's `Teacher` value: initials, a CID, or something that is nobody's. */
	teacher: string | null;
	/** The CID the request holds behind `teacher`; with one, it alone says whose student this is (`isTheirs()`). */
	teacherCid: string | null;
	/** The teachers a training admin allowed to examine this request (`enrollments.allowedExaminers`). */
	allowedExaminers?: readonly { cid: string }[] | null;
};

/** A teacher as the roster has them. */
export type RosterTeacher = {
	cid: string;
	initials: string | null;
	status: string;
	removedAt: Date | null;
};

/** Someone who is, or may be, named on a card. */
export type Person = { cid: string; initials: string | null };

export type ExamineReason =
	'off-roster' | 'on-leave' | 'is-student' | 'not-qualified' | 'assigned-teacher';

/**
 * `over`: the teacher gave more than 40% of the training (`percent`, their
 * share). `assigned-teacher`: the shares can't be told, and they are the
 * student's teacher.
 */
export type ExamineAnswer =
	| { ok: true }
	| { ok: false; reason: ExamineReason }
	| { ok: false; reason: 'over'; percent: number };

/**
 * A claim's or a result's answer: as `ExamineAnswer`, or `not-theirs` when the
 * step isn't open to them at all (not at Rating Exam, claimed already, or
 * someone else's to record).
 */
export type ExamStepAnswer = ExamineAnswer | { ok: false; reason: 'not-theirs' };

/**
 * Which parts of the rule a caller asks for.
 *
 * - `candidate`: someone who could be given the exam. On the teacher roster and
 *   active, not the student, evaluates the course (any course, for Custom
 *   Training), and the share allows them.
 * - `claimant`: a teacher the caller has already found on the roster, asking
 *   to see or claim the exam. As a candidate, but leave is not asked: `/teach`
 *   and the claim have always let a teacher on leave through. Only the exam
 *   post, who is pinged, asks it.
 * - `on-card`: the examiner on the card, recording the result. Not the
 *   student, evaluates the course as a claimant must (unless a training admin
 *   allowed them for this exam), and the share allows them.
 * - `teacher-only`: only the share.
 */
export type ExamineAs =
	| {
			part: 'candidate';
			teacher: RosterTeacher;
			levels: ReadonlyMap<string, QualificationLevel | string>;
	  }
	| {
			part: 'claimant';
			teacher: Person;
			levels: ReadonlyMap<string, QualificationLevel | string>;
	  }
	| {
			part: 'on-card';
			teacher: Person;
			levels: ReadonlyMap<string, QualificationLevel | string>;
	  }
	| { part: 'teacher-only'; teacher: Person };

const yes: ExamineAnswer = { ok: true };
const no = (reason: ExamineReason): ExamineAnswer => ({ ok: false, reason });
const notTheirs: ExamStepAnswer = { ok: false, reason: 'not-theirs' };

/** Whether a teacher's levels make them an evaluator for this course. */
function evaluates(
	course: string,
	levels: ReadonlyMap<string, QualificationLevel | string>
): boolean {
	if (findCourse(course)?.examOptional) return [...levels.values()].includes('evaluator');
	return levels.get(course) === 'evaluator';
}

/** May this teacher examine, given the request's `shares` (live or saved, as the place reads them)? */
export async function mayExamine(
	exam: ExamFacts,
	as: ExamineAs,
	shares: TrainingShares
): Promise<ExamineAnswer> {
	if (as.part === 'candidate') {
		if (as.teacher.removedAt !== null) return no('off-roster');
		if (as.teacher.status !== 'active') return no('on-leave');
	}
	if (as.part !== 'teacher-only' && as.teacher.cid === exam.cid) return no('is-student');
	const allowed = exam.allowedExaminers?.some((entry) => entry.cid === as.teacher.cid) ?? false;
	if ('levels' in as && !evaluates(exam.course, as.levels)) {
		// The allowance stands in for the level only for the examiner already on the card.
		if (!(as.part === 'on-card' && allowed)) return no('not-qualified');
	}
	// A training admin's allowance for this teacher stands in for the share, whatever it is.
	if (allowed) return yes;
	const share = examinerShare(shares, as.teacher, exam);
	if (share.may) return yes;
	if (share.reason === 'over') return { ok: false, reason: 'over', percent: share.percent };
	return no('assigned-teacher');
}

type Request = ExamFacts & {
	status: string;
	reInstructor: string | null;
	/** The CID the request holds behind `reInstructor`; with one, it alone says whose exam this is. */
	reInstructorCid: string | null;
};

/** Someone claims a rating exam nobody has claimed yet. */
export async function mayClaimExam(
	request: Request,
	teacher: Person,
	levels: ReadonlyMap<string, QualificationLevel | string>,
	shares: TrainingShares
): Promise<ExamStepAnswer> {
	if (request.status !== 'rating-exam' || request.reInstructor) return notTheirs;
	return mayExamine(request, { part: 'claimant', teacher, levels }, shares);
}

/**
 * The request's examiner (`isTheirs()`) records the result, passed or not.
 * They must evaluate the course by `levels`, their current qualifications, as
 * a claimant must (`not-qualified` otherwise), unless a training admin allowed
 * them for this exam.
 */
export async function mayRecordExam(
	request: Request,
	teacher: Person,
	levels: ReadonlyMap<string, QualificationLevel | string>,
	shares: TrainingShares
): Promise<ExamStepAnswer> {
	if (request.status !== 'rating-exam') return notTheirs;
	if (!isTheirs(request, 'examiner', teacher)) return notTheirs;
	return mayExamine(request, { part: 'on-card', teacher, levels }, shares);
}

/**
 * Release this exam's answer (decisions/0055): `not-theirs` when the request
 * isn't at Rating Exam, `no-examiner` when the card names nobody,
 * `someone-else` when it names another (`examiner`, the card's value) and the
 * actor isn't a training admin. Asked in that order.
 */
export type ReleaseAnswer =
	| { ok: true }
	| { ok: false; reason: 'not-theirs' }
	| { ok: false; reason: 'no-examiner' }
	| { ok: false; reason: 'someone-else'; examiner: string };

/**
 * Who may release a claim on a rating exam: the request's examiner
 * (`isTheirs()`: the CID held behind the card's `RE Instructor`, or its value
 * where none is held), or a training admin, while the request is at Rating Exam. The one rule
 * `/teach`, a request's page and the step itself ask. `teacher` is null for
 * someone who isn't one, or whose initials weren't read.
 */
export function mayReleaseExam(
	request: Pick<Request, 'status' | 'reInstructor' | 'reInstructorCid'>,
	who: { admin: boolean; teacher: Person | null }
): ReleaseAnswer {
	if (request.status !== 'rating-exam') return { ok: false, reason: 'not-theirs' };
	const examiner = request.reInstructor?.trim();
	if (!examiner) return { ok: false, reason: 'no-examiner' };
	if (who.admin || (who.teacher && isTheirs(request, 'examiner', who.teacher))) return { ok: true };
	return { ok: false, reason: 'someone-else', examiner };
}

/**
 * What a teacher refused a claim or a result is told, when it is the 40% rule
 * that refuses them: "You gave 45% of their training, so you can't examine."
 * Null for any other answer; the caller says what it always has.
 */
export function examRefusal(answer: ExamStepAnswer): string | null {
	if (answer.ok || answer.reason !== 'over') return null;
	return `You gave ${shareText(answer.percent)} of their training, so you can't examine.`;
}

/** Edit card's answer on its examiner: may, refused with what to say, or null when it can't be told now. */
export type EditCardExaminer = { ok: true } | { ok: false; message: string } | null;

/**
 * Whether Edit card may name this examiner (`value`, as the dropdown has it),
 * compared as people (initials or CID), not as dropdown text. A value that
 * matches no teacher (`VATUSA`, a name) is nobody's and is accepted without
 * asking VATUSA. Anyone else is asked the share, read live (with the saved
 * fallback, `readTrainingShares`).
 *
 * Null when identity can't be asked for teachers' initials, so who the value
 * names can't be told.
 */
export async function editCardExaminer(
	db: Database,
	env: RecordsEnv,
	reads: IdentityReads,
	value: string,
	request: ShareRequest & Pick<ExamFacts, 'teacher' | 'teacherCid' | 'allowedExaminers'>
): Promise<EditCardExaminer> {
	const { teachers, failed } = await readTeachers(db, reads);
	if (failed.length > 0) return null;
	const person = findTeacher(value, teachers);
	if (!person) return { ok: true };

	const { shares } = await readTrainingShares(db, env, request);
	const answer = await mayExamine(request, { part: 'teacher-only', teacher: person }, shares);
	if (answer.ok) return { ok: true };
	if (answer.reason !== 'over') {
		return { ok: false, message: "The examiner can't be the student's teacher." };
	}
	const name = (await getPeople(db)).get(person.cid)?.name || value;
	return {
		ok: false,
		message: `${name} gave ${shareText(answer.percent)} of their training, so they can't examine.`
	};
}
