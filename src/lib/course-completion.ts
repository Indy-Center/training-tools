/**
 * The end of a course of training: who may move it on, where it goes, and what
 * it earns.
 *
 * Pure, like `$lib/training-flow.ts`, so every rule is testable without Jira or
 * a database. The Jira writes are in `$lib/server/enrollments/completion.ts`.
 *
 *   In Training ──teacher: training complete──┬─(rating exam, rating not held)> Rating Exam
 *        ▲                                    │                                   │
 *        │                                    │        examiner: claim, then passed │ not passed
 *        │                                    │                                   │      │
 *        │                                    └─(otherwise)> Certification Update <┘      ▼
 *        │                                                          │                Needs CATP
 *        │                                         certification applied automatically    │
 *        │                                                          │                     │
 *        │                                               TA: audit complete ──> Completed │
 *        └──────────────────────── TA returns it to training, on the board ───────────────┘
 *
 * See decisions/0021-end-of-course-flows.md
 */
import { canHold, findCredential, highestCertification } from './certifications';
import { findCourse } from './courses';
import { hasEvaluation, isTheirs, RATING_EXAMS } from './teachers';
import { ratingId } from './user';

export type AfterTraining = 'rating-exam' | 'certification-update';

/**
 * Whether a student already holds the rating a course's exam examines for.
 *
 * `held` is the VATSIM rating id on their active roster row
 * (`heldRating()` in `$lib/server/enrollments/held-rating`), or null when they
 * have no such row or it couldn't be read: that is not held. A rating above
 * the exam's holds it too, SUP and ADM among them. Never true for a course
 * with no rating exam of its own, Custom Training included.
 */
export function holdsExamRating(course: string, held: number | null): boolean {
	const examined = ratingId(RATING_EXAMS[course as keyof typeof RATING_EXAMS] ?? '');
	return examined !== null && held !== null && held >= examined;
}

/** What a teacher is told who asks for a rating exam for a student `holdsExamRating()`. */
export const NO_EXAM_FOR_A_HOLDER =
	'They already hold the rating this course examines for, so there is no rating exam.';

/**
 * Where a course goes when its teacher marks the training complete: to its
 * rating exam, unless it has none or the student already holds the rating.
 */
export function afterTraining(course: string, held: number | null): AfterTraining {
	return hasEvaluation(course) && !holdsExamRating(course, held)
		? 'rating-exam'
		: 'certification-update';
}

/**
 * Everywhere a course may go when its teacher marks the training complete.
 *
 * One answer for the six standard courses, by what the student holds. Two for
 * a course whose exam is optional (Custom Training): the teacher chooses,
 * because only they know whether what they taught needs examining.
 */
export function afterTrainingOptions(course: string, held: number | null): AfterTraining[] {
	if (findCourse(course)?.examOptional) return ['rating-exam', 'certification-update'];
	return [afterTraining(course, held)];
}

export type CredentialChange =
	/** Replaces the certification they hold: the ladder is one at a time. */
	| { action: 'set-certification'; code: string }
	/** Held alongside their certification. */
	| { action: 'grant-endorsement'; code: string }
	| {
			action: 'none';
			reason:
				| 'already-held'
				/** They already hold a certification above this one; never move someone down. */
				| 'holds-higher'
				/** An endorsement that cannot be held with what they hold now. */
				| 'cannot-hold'
				/** The course is not in the credential catalogue. */
				| 'no-credential';
	  };

/**
 * What finishing a course does to what a controller holds.
 *
 * A course earns the credential of the same code. A certification only ever
 * moves someone **up**: a card for S-GC arriving for someone who already holds
 * A-LC — a hand-filed issue, a late paperwork catch-up — changes nothing,
 * rather than quietly taking their higher certification away. An endorsement
 * is granted only while it can be held: an S-LC card finished by someone
 * already at A-LC or above changes nothing either.
 */
export function credentialChangeFor(course: string, held: readonly string[]): CredentialChange {
	const credential = findCredential(course);
	if (!credential) return { action: 'none', reason: 'no-credential' };

	if (held.includes(credential.code)) return { action: 'none', reason: 'already-held' };

	if (credential.kind === 'endorsement') {
		return canHold(credential.code, held)
			? { action: 'grant-endorsement', code: credential.code }
			: { action: 'none', reason: 'cannot-hold' };
	}

	const currentRank = highestCertification(held)?.rank ?? 0;
	if (currentRank > credential.rank) return { action: 'none', reason: 'holds-higher' };

	return { action: 'set-certification', code: credential.code };
}

/** Something a card must carry before its course's certification is applied. */
export type CompletionEvidence =
	'training-completed' | 'training-completed-since-fail' | 're-instructor' | 're-completed';

/** Each by the name of its field on the TRK card, which is where it gets fixed. */
export const COMPLETION_EVIDENCE_LABELS: Record<CompletionEvidence, string> = {
	'training-completed': 'Training Completed',
	'training-completed-since-fail': 'Training Completed (after the failed exam)',
	're-instructor': 'RE Instructor',
	're-completed': 'RE Completed'
};

/** The fields on a TRK card that show a course was finished. */
export type CardEvidence = {
	trainingCompleted: string | null;
	/** `RE Failed`: when set, `Training Completed` must be after it. */
	reFailed: string | null;
	reInstructor: string | null;
	reCompleted: string | null;
};

/**
 * What a card at Certification Update still lacks, for its course.
 *
 * Every course needs `Training Completed`. The four that end in a rating exam
 * also need an examiner and `RE Completed`, unless the student already holds
 * the rating (`held`, as `holdsExamRating()` takes it) and so sat no exam. A
 * card that reached Certification Update without them was dragged there — past
 * the exam, or before the training was done — and certifying from it would
 * grant something nobody earned. Every step taken through this app writes its
 * field before it moves the card, so a card moved here never lacks one.
 */
export function missingEvidence(
	course: string,
	card: CardEvidence,
	held: number | null
): CompletionEvidence[] {
	const missing: CompletionEvidence[] = [];

	if (!card.trainingCompleted) missing.push('training-completed');
	// A failed exam leaves Training Completed as it was, so it must be dated
	// again after the fail (YYYY-MM-DD strings compare as dates).
	else if (card.reFailed && card.trainingCompleted <= card.reFailed) {
		missing.push('training-completed-since-fail');
	}
	if (afterTraining(course, held) === 'rating-exam') {
		if (!card.reInstructor) missing.push('re-instructor');
		if (!card.reCompleted) missing.push('re-completed');
	}

	return missing;
}

/**
 * What Edit card warns when Audit is the chosen stage: what `missingEvidence()`
 * says a card with these values would lack, or null when it would lack nothing.
 * A warning only — the admin may still save, and the hold then works as usual
 * (decisions/0024), releasing itself once the fields are filled.
 */
export function holdWarning(
	course: string,
	card: CardEvidence,
	held: number | null
): string | null {
	const missing = missingEvidence(course, card, held);
	if (missing.length === 0) return null;
	const labels = missing.map((key) => COMPLETION_EVIDENCE_LABELS[key]);
	return `This card will be held: missing ${labels.join(', ')}.`;
}

/** As stored on a request (`certification_hold`): the keys, comma-separated. */
export function formatHold(missing: readonly CompletionEvidence[]): string | null {
	return missing.length > 0 ? missing.join(',') : null;
}

/** A stored hold, as the field names an admin has to fill in. */
export function holdLabels(hold: string | null): string[] {
	if (!hold) return [];
	return hold
		.split(',')
		.flatMap((key) =>
			key in COMPLETION_EVIDENCE_LABELS
				? [COMPLETION_EVIDENCE_LABELS[key as CompletionEvidence]]
				: []
		);
}

type Request = {
	/** The student. */
	cid: string;
	course: string;
	status: string;
	/** TRK's `Teacher` value. */
	teacher: string | null;
	/** The CID held behind `teacher`, when the app knows whose name it is. */
	teacherCid: string | null;
	/** TRK's `RE Instructor` value. */
	reInstructor: string | null;
};

type Teacher = { cid: string; initials: string | null };

/**
 * Nobody signs off their own training. A teacher can be a student, but the app
 * never lists their own request as theirs to act on.
 */
function isOwn(request: Request, teacher: Teacher): boolean {
	return request.cid === teacher.cid;
}

/** The assigned teacher marks training complete. */
export function canCompleteTraining(request: Request, teacher: Teacher): boolean {
	return (
		request.status === 'in-training' &&
		!isOwn(request, teacher) &&
		isTheirs(request, 'teacher', teacher)
	);
}

/** Who may claim an exam and record its result is `$lib/server/enrollments/examiners.ts`. */
