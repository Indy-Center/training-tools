import { findCourse } from '$lib/courses';
import { findTeacher, isAssignedTo, type QualificationLevel } from '$lib/teachers';
import { readTeachers, type IdentityReads } from '$lib/server/teachers';
import type { Database } from '$lib/server/db';

/**
 * The one place that answers "may this teacher examine this student?".
 *
 * Asked wherever an examiner is named or acts: who the exam post pings,
 * `/teach`'s exam list, the claim, the result, Edit card's examiner and the
 * CTRS read-back's exam half. The answer is asynchronous and carries a reason,
 * so a rule that reads VATUSA can take the place of the qualification check
 * without any caller changing.
 *
 * The exam is an independent check of the training: the student's assigned
 * teacher never examines them, whatever they are qualified for and whoever is
 * on the card. That is stated here and nowhere else.
 */

/** What the rule needs of the request: its student, its course and its teacher value. */
export type ExamFacts = {
	/** The student's CID. */
	cid: string;
	course: string;
	/** The card's `Teacher` value: initials, a CID, or something that is nobody's. */
	teacher: string | null;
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

export type ExamineAnswer = { ok: true } | { ok: false; reason: ExamineReason };

/**
 * Which parts of the rule a caller asks for.
 *
 * - `candidate`: someone who could be given the exam. On the teacher roster and
 *   active, not the student, evaluates the course (any course, for Custom
 *   Training), and not the assigned teacher.
 * - `claimant`: a teacher the caller has already found on the roster, asking
 *   to see or claim the exam. As a candidate, but leave is not asked: `/teach`
 *   and the claim have always let a teacher on leave through. Only the exam
 *   post, who is pinged, asks it.
 * - `on-card`: someone already on the card, acting. Not the student and not
 *   the assigned teacher.
 * - `teacher-only`: only not the assigned teacher.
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
	| { part: 'on-card'; teacher: Person }
	| { part: 'teacher-only'; teacher: Person };

const yes: ExamineAnswer = { ok: true };
const no = (reason: ExamineReason): ExamineAnswer => ({ ok: false, reason });

/** Whether a teacher's levels make them an evaluator for this course. */
function evaluates(
	course: string,
	levels: ReadonlyMap<string, QualificationLevel | string>
): boolean {
	if (findCourse(course)?.examOptional) return [...levels.values()].includes('evaluator');
	return levels.get(course) === 'evaluator';
}

export async function mayExamine(exam: ExamFacts, as: ExamineAs): Promise<ExamineAnswer> {
	if (as.part === 'candidate') {
		if (as.teacher.removedAt !== null) return no('off-roster');
		if (as.teacher.status !== 'active') return no('on-leave');
	}
	if (as.part !== 'teacher-only' && as.teacher.cid === exam.cid) return no('is-student');
	if ('levels' in as && !evaluates(exam.course, as.levels)) return no('not-qualified');
	if (isAssignedTo(exam.teacher, as.teacher)) return no('assigned-teacher');
	return yes;
}

type Request = ExamFacts & { status: string; reInstructor: string | null };

/** Someone claims a rating exam nobody has claimed yet. */
export async function mayClaimExam(
	request: Request,
	teacher: Person,
	levels: ReadonlyMap<string, QualificationLevel | string>
): Promise<boolean> {
	if (request.status !== 'rating-exam' || request.reInstructor) return false;
	return (await mayExamine(request, { part: 'claimant', teacher, levels })).ok;
}

/** The examiner on the card records the result, passed or not. */
export async function mayRecordExam(request: Request, teacher: Person): Promise<boolean> {
	if (request.status !== 'rating-exam') return false;
	if (!isAssignedTo(request.reInstructor, teacher)) return false;
	return (await mayExamine(request, { part: 'on-card', teacher })).ok;
}

/**
 * Whether the examiner Edit card is given is the student's assigned teacher,
 * the two compared as people (initials or CID), not as dropdown text. A value
 * that matches no teacher (`VATUSA`, a name) is nobody's and is accepted.
 *
 * Null when identity can't be asked for teachers' initials, so who the value
 * names can't be told.
 */
export async function examinerIsAssignedTeacher(
	db: Database,
	reads: IdentityReads,
	value: string,
	exam: Pick<ExamFacts, 'teacher'>
): Promise<boolean | null> {
	const { teachers, failed } = await readTeachers(db, reads);
	if (failed.length > 0) return null;
	const person = findTeacher(value, teachers);
	if (!person) return false;
	const answer = await mayExamine(
		{ cid: '', course: '', teacher: exam.teacher },
		{ part: 'teacher-only', teacher: person }
	);
	return !answer.ok;
}
