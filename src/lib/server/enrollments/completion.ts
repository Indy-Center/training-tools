import { and, asc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import {
	afterTrainingOptions,
	canCompleteTraining,
	credentialChangeFor,
	formatHold,
	holdLabels,
	holdsExamRating,
	missingEvidence,
	NO_EXAM_FOR_A_HOLDER,
	type AfterTraining,
	type CompletionEvidence,
	type CredentialChange
} from '$lib/course-completion';
import { findCourse } from '$lib/courses';
import { heldBehind } from '$lib/teachers';
import { getHeldCredentials, grantCredential, setCertification } from '$lib/server/certifications';
import { logRequestEvent } from '$lib/server/activity';
import { syncMembers } from '$lib/server/discord/larry';
import { issueUrl, JiraError, resolveJiraConfig, type JiraConfig } from '$lib/server/jira/client';
import { commentOnIssue, transitionIssueToStatus } from '$lib/server/jira/enrollment';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { fetchEnrollmentIssue } from '$lib/server/jira/issues';
import {
	CERTIFICATION_UPDATE_STATUS,
	COMPLETED_STATUS,
	fetchCardEvidence,
	findSelectOption,
	NEEDS_CATP_STATUS,
	RATING_EXAM_STATUS,
	toFacilityDate,
	updateIssueFields
} from '$lib/server/jira/progress';
import { RE_INSTRUCTOR_FIELD } from '$lib/server/jira/status';
import { syncEnrollmentIssue } from './status-sync';
import { holdExaminerCid } from './held-cids';
import { heldRating } from './held-rating';
import { announceArrivals } from './announce';
import { announcePairings } from './pairings';
import { notify } from '$lib/server/notify';
import { identityReads, type IdentityReads } from '$lib/server/teachers';
import {
	examRefusal,
	mayClaimExam,
	mayRecordExam,
	mayReleaseExam,
	type ExamStepAnswer,
	type ReleaseAnswer
} from './examiners';
import {
	RELEASE_NO_EXAMINER,
	releaseClaimedBy,
	releaseNote,
	releaseReasonError
} from '$lib/exam-release';
import { CANT_TELL, readTrainingShares } from './training-share';
import { getCurrentQualifications } from '$lib/server/teachers/qualifications';
import { certificationHeldNotice } from './notices';
import { getKeptEdition } from './edition';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { CMS_UNREADABLE } from '$lib/gradesheets-switch';
import { plansOutstanding, settledPlans, stillToPass } from '$lib/passing';
import { CmsError } from '$lib/server/cms';
import type { CourseEdition } from '$lib/server/cms/courseware';

/**
 * The end of a course of training, as writes.
 *
 * Who may do each step, and where it leads, is decided by the pure functions in
 * `$lib/course-completion.ts`. The steps that end training or an exam ask those
 * themselves of the teacher taking them (`Actor`), whichever route calls; the
 * pages ask the same rules only to decide what to show.
 *
 * **Jira is still the authority on where a request is** (0014). So each step
 * writes to the card first — the date, then the move — and only then reads the
 * card back onto our row, through the same `applyIssueMove()` the webhook and
 * the sweep use. If Jira refuses, nothing here has changed and the person is
 * told why. Nothing is set locally that Jira did not agree to.
 *
 * **The certification is not applied by these steps.** It is applied by
 * `applyCertificationUpdate()` whenever a request is found sitting in
 * `certification-update` without having had it — which covers a card a teacher
 * completed here, and equally one somebody dragged across the board by hand.
 *
 * See decisions/0021-end-of-course-flows.md
 */

/**
 * `refused`: the step wasn't the actor's to take, so nothing was tried.
 * `status`: the answer a route gives, where the step says (a course that
 * can't end yet, the CMS unreadable, Edit card's refusals). `detail`: what
 * Jira said, when it refused a write; `message` is what a person is told.
 * `field`: the form field the message belongs on, where it is one.
 */
export type FlowResult =
	| { ok: true }
	| {
			ok: false;
			message: string;
			refused?: boolean;
			status?: 400 | 409 | 502 | 503;
			detail?: string;
			field?: 'reason';
	  };

/**
 * How many one pass will attempt. A handful of courses finish in a week, so
 * this is only ever a guard against a backlog after a long outage.
 */
const BATCH_SIZE = 25;

export const NOT_CONFIGURED =
	'Jira is not set up for this app right now, so the card cannot be updated. Tell a training admin.';
const NOT_FILED =
	'This request has not reached the TRK board yet, so there is no card to update. Tell a training admin.';

/** A request by id, for an action that was handed one by a form. */
export async function getEnrollment(db: Database, id: string): Promise<Enrollment | null> {
	const enrollment = await db.query.enrollmentsTable.findFirst({
		where: and(eq(enrollmentsTable.id, id), isNull(enrollmentsTable.withdrawnAt))
	});
	return enrollment ?? null;
}

/** One step's write to the card: see `onCard()`. */
export type CardWrite = (config: JiraConfig, issueKey: string) => Promise<FlowResult | void>;

/**
 * Run one step against the card. Everything Jira can throw becomes a message
 * for the person who pressed the button; the detail goes to the log.
 *
 * `reads` is the request's reads of identity, so the passes that follow the
 * write ask it about each teacher once between them.
 */
export async function onCard(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	step: string,
	write: CardWrite,
	reads: IdentityReads = identityReads(env)
): Promise<FlowResult> {
	const config = resolveJiraConfig(env);
	if (!config) return { ok: false, message: NOT_CONFIGURED };
	if (!enrollment.jiraIssueKey) return { ok: false, message: NOT_FILED };

	const issueKey = enrollment.jiraIssueKey;

	try {
		const result = await write(config, issueKey);
		if (result && !result.ok) return result;
	} catch (err) {
		const detail = err instanceof JiraError ? err.message : String(err);
		console.error(`[training-tools] ${step} failed`, issueKey, detail);
		return {
			ok: false,
			message: `Jira would not accept that for ${issueKey}, so nothing has changed. A training admin can see why on the card.`,
			detail
		};
	}

	// The card has changed; bring our row into line now rather than waiting for
	// the webhook. If this read fails the webhook and the sweep still catch it,
	// so it is not a reason to tell the person their step failed.
	try {
		await syncEnrollmentIssue(db, env, issueKey);
		await applyPendingCertificationUpdates(db, env);
		await announceArrivals(db, env, reads);
		await announcePairings(db, env, undefined, reads);
	} catch (err) {
		console.error(`[training-tools] ${step}: could not read ${issueKey} back`, err);
	}

	return { ok: true };
}

/** Who did it, on the card itself: every write here is made by one API account. */
export async function note(config: JiraConfig, issueKey: string, text: string): Promise<void> {
	await commentOnIssue(config, issueKey, `${text} (through training.flyindycenter.com)`).catch(
		(err) => console.error('[training-tools] could not comment on', issueKey, err)
	);
}

/**
 * Who takes a step. A teacher is held to `$lib/course-completion`'s rules by
 * the step itself, whoever calls it. A CTRS record found on VATUSA is not: the
 * read-back has already decided it (`ctrs-decisions.ts`). Nor is a gradesheet
 * that ended the course: its teacher was the assigned one when it was saved,
 * and the move it owes is made whoever the card names by then
 * (`$lib/server/lessons/card-moves.ts`); `name` is its teacher's.
 */
export type Actor =
	TeacherActor | { kind: 'ctrs-record'; name: string } | { kind: 'gradesheet'; name: string };

/** A teacher signed in here; `name` goes in the card's note. */
export type TeacherActor = {
	kind: 'teacher';
	cid: string;
	initials: string | null;
	name: string;
};

export const NOT_YOURS = 'That is not yours to do, or it has already been done. Reload the page.';

/** A step refused because it isn't the actor's to take; nothing was written. */
const refused = (): FlowResult => ({ ok: false, message: NOT_YOURS, refused: true });

/** A claim or result refused: by the 40% rule, saying their share (`examRefusal()`), or as not theirs. */
const refusedFor = (answer: ExamStepAnswer): FlowResult => ({
	ok: false,
	message: examRefusal(answer) ?? NOT_YOURS,
	refused: true
});

/**
 * Whether a teacher may give this exam's result (`mayRecordExam()`), on their
 * current qualifications and the request's shares read live
 * (`readTrainingShares()`: the saved ones while VATUSA can't be read). An
 * examiner who no longer evaluates the course, and wasn't allowed for this
 * exam, is told what a claim refused as `not-qualified` is told: `NOT_YOURS`.
 * Null when they may, or the actor isn't a teacher: a CTRS record's result was
 * judged by the read-back (`ctrs-decisions.ts`), with the shares it read.
 */
async function resultRefusal(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	actor: Actor
): Promise<FlowResult | null> {
	if (actor.kind !== 'teacher') return null;
	const qualifications = await getCurrentQualifications(db, actor.cid);
	const levels = new Map(qualifications.map((row) => [row.code, row.level]));
	// Not theirs at all, or not an evaluator (no share changes either), is refused before VATUSA is asked.
	const step = await mayRecordExam(enrollment, actor, levels, CANT_TELL);
	if (!step.ok && (step.reason === 'not-theirs' || step.reason === 'not-qualified')) {
		return refused();
	}
	const { shares } = await readTrainingShares(db, env, enrollment);
	const answer = await mayRecordExam(enrollment, actor, levels, shares);
	return answer.ok ? null : refusedFor(answer);
}

/**
 * Whether a gradesheet student's course may end (decisions/0049): every
 * lesson plan of their kept edition, as it is now, that is not an exam is
 * passed. Placing's credits join the passes once there are any.
 *
 * Null when it may end, or when the rule doesn't hold the request: not a
 * gradesheet student, or one whose gradesheets ended (after Needs CATP).
 * Otherwise the refusal: "Still to pass: <codes>." (400), or the CMS's line
 * while the edition can't be read (503).
 */
export async function courseEndRefusal(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	now: Date
): Promise<{ message: string; status: 400 | 503 } | null> {
	const outstanding = await plansToPass(env, db, enrollment, now);
	if (outstanding === null) return null;
	if (outstanding === 'unreadable') return { message: CMS_UNREADABLE, status: 503 };
	const message = stillToPass(outstanding);
	return message ? { message, status: 400 } : null;
}

/**
 * The lesson plans a gradesheet student still has to pass before their course
 * may end, as `courseEndRefusal()` reads them: empty once every one is passed
 * or credited by placing (`settledPlans()`).
 * Null when the rule doesn't hold the request; `'unreadable'` while the
 * edition can't be read.
 */
export async function plansToPass(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	now: Date
): Promise<{ code: string }[] | 'unreadable' | null> {
	if (!isGradesheetStudent(enrollment) || enrollment.gradesheetsEndedOn !== null) return null;

	let edition: CourseEdition | null;
	try {
		edition = await getKeptEdition(env, db, enrollment, now);
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error('[training-tools] the edition could not be read to end a course:', err.message);
		edition = null;
	}
	if (!edition) return 'unreadable';

	const plans = edition.modules.flatMap((module) => module.lessonPlans);
	return plansOutstanding(plans, settledPlans(plans, enrollment));
}

/** What each step says on the card, and the passes that follow it. */
export type StepOptions = {
	/** Replaces the usual card note. */
	comment?: string;
	/** The cron run's reads of identity, for the passes that follow the step: see `onCard()`. */
	reads?: IdentityReads;
};

/**
 * The teacher marks the training complete.
 *
 * Stamps `Training Completed` with `on`, then moves the card: to Rating Exam
 * when the course ends in one and the student doesn't already hold its rating
 * (`heldRating()`, read now), otherwise straight to Audit. Where a course
 * allows either (`afterTrainingOptions()`), `to` is the teacher's choice and is
 * required. A rating exam asked for a student who holds the rating is refused.
 *
 * `on` is a facility day, `YYYY-MM-DD`: a training report's session day,
 * today for `/teach`'s button, a CTRS record's day for the read-back.
 * `comment` replaces the usual card note, for a step that has to say more than
 * who took it: `/teach`'s button says no training report was filed (0038).
 *
 * A gradesheet student's course ends only once `courseEndRefusal()` has
 * nothing to say, whoever takes the step; who may act is asked first, so a
 * teacher it isn't theirs to end is told that, not what is still to pass.
 */
export async function completeTraining(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	actor: Actor,
	{ to, on, now, comment, reads }: StepOptions & { to?: AfterTraining; on: string; now: Date }
): Promise<FlowResult> {
	if (actor.kind === 'teacher' && !canCompleteTraining(enrollment, actor)) return refused();

	const notYet = await courseEndRefusal(env, db, enrollment, now);
	if (notYet) return { ok: false, ...notYet };

	const held = await heldRating(db, enrollment.cid);
	const options = afterTrainingOptions(enrollment.course, held);
	const chosen = to ?? (options.length === 1 ? options[0] : undefined);
	if (!chosen || !options.includes(chosen)) {
		const holder = to === 'rating-exam' && holdsExamRating(enrollment.course, held);
		return {
			ok: false,
			message: holder ? NO_EXAM_FOR_A_HOLDER : 'Choose whether this training ends in a rating exam.'
		};
	}

	const next = chosen === 'rating-exam' ? RATING_EXAM_STATUS : CERTIFICATION_UPDATE_STATUS;

	const write: CardWrite = async (config, issueKey) => {
		await updateIssueFields(config, issueKey, { [JIRA_FIELDS.trainingCompleted]: on });
		await transitionIssueToStatus(config, issueKey, next);
		await note(config, issueKey, comment ?? `Training marked complete by ${actor.name}.`);
	};
	return onCard(db, env, enrollment, 'complete training', write, reads);
}

/**
 * An evaluator claims a rating exam: they become the card's RE Instructor.
 *
 * The claimer is checked against `mayClaimExam()` on their current
 * qualifications, all but whether it is claimed already, before the card is
 * read: so two evaluators pressing the button moments apart do not silently
 * overwrite each other, and the second is told who has it. A card naming
 * nobody is then checked against the whole rule, so our row's examiner still
 * refuses the claim.
 *
 * Two claims that both read the card before either wrote to it are settled by
 * our row: the examiner's CID is held (`./held-cids.ts`) in one guarded
 * statement before the card is written, only while nobody's is, and the claim
 * that finds one held is refused as `NOT_YOURS` with nothing written.
 *
 * The 40% rule reads the student's shares live, once, before the card
 * (`readTrainingShares()`: the saved ones while VATUSA can't be read). Refused
 * by it, the claimer is told their share: "You gave 45% of their training, so
 * you can't examine."
 */
export async function claimExam(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	examiner: TeacherActor
): Promise<FlowResult> {
	const qualifications = await getCurrentQualifications(db, examiner.cid);
	const levels = new Map(qualifications.map((row) => [row.code, row.level]));
	const candidate = { cid: examiner.cid, initials: examiner.initials };
	// Read live once, before the card: the claim and its check again share it.
	const { shares } = await readTrainingShares(db, env, enrollment);
	const first = await mayClaimExam(
		{ ...enrollment, reInstructor: null, reInstructorCid: null },
		candidate,
		levels,
		shares
	);
	if (!first.ok) return refusedFor(first);

	return onCard(db, env, enrollment, 'claim exam', async (config, issueKey) => {
		const live = await fetchEnrollmentIssue(config, issueKey);
		const taken = live?.fields?.[RE_INSTRUCTOR_FIELD]?.value?.trim();
		if (taken) {
			// Not a failure of ours: let the read-back below show them who has it.
			await syncEnrollmentIssue(db, env, issueKey);
			return { ok: false, message: `This exam has already been claimed by ${taken}.` };
		}
		// The card names nobody: the rule whole, our row's examiner included.
		const whole = await mayClaimExam(enrollment, candidate, levels, shares);
		if (!whole.ok) return refusedFor(whole);

		const option = await findSelectOption(config, issueKey, RE_INSTRUCTOR_FIELD, [
			examiner.initials,
			examiner.cid
		]);
		if (!option) {
			return {
				ok: false,
				message: `TRK's RE Instructor list has no option for ${examiner.initials ?? examiner.cid}. Ask a training admin to add it, then try again.`
			};
		}

		// Two claims can both read a card that names nobody. The held CID is
		// the lock between them: one statement takes it only while nobody holds
		// it, and the claim that finds it taken writes nothing to the card.
		const held = await db
			.update(enrollmentsTable)
			.set({ reInstructorCid: examiner.cid })
			.where(and(eq(enrollmentsTable.id, enrollment.id), isNull(enrollmentsTable.reInstructorCid)))
			.returning({ id: enrollmentsTable.id });
		if (held.length === 0) return refused();

		try {
			await updateIssueFields(config, issueKey, { [RE_INSTRUCTOR_FIELD]: { id: option.id } });
		} catch (err) {
			// Jira didn't take the name, so nobody is held: let go, if it is still ours.
			await db
				.update(enrollmentsTable)
				.set({ reInstructorCid: null })
				.where(
					and(
						eq(enrollmentsTable.id, enrollment.id),
						eq(enrollmentsTable.reInstructorCid, examiner.cid)
					)
				);
			throw err;
		}
		await note(config, issueKey, `Rating exam claimed by ${examiner.name}.`);
		await logRequestEvent(db, {
			cid: enrollment.cid,
			event: 'exam.claimed',
			actor: examiner.cid,
			note: `${enrollment.course}, card ${issueKey}`
		});
	});
}

/**
 * Who releases a claim: a teacher (their initials say whether the card is
 * theirs; null when they aren't one, or weren't read), or a training admin.
 * `name` goes in the card's note.
 */
export type ReleaseActor = {
	cid: string;
	initials: string | null;
	name: string;
	admin: boolean;
};

/** Release this exam's refusal for `answer` and `reason`, in `mayReleaseExam()`'s order, the reason last. */
function releaseRefusal(answer: ReleaseAnswer, reason: string): FlowResult | null {
	if (!answer.ok) {
		if (answer.reason === 'not-theirs') return refused();
		if (answer.reason === 'no-examiner') {
			return { ok: false, message: RELEASE_NO_EXAMINER, status: 409 };
		}
		return { ok: false, message: releaseClaimedBy(answer.examiner), refused: true };
	}
	const wrong = releaseReasonError(reason);
	return wrong ? { ok: false, message: wrong, status: 400, field: 'reason' } : null;
}

/**
 * The examiner who holds the claim on a rating exam, or a training admin,
 * releases it (decisions/0055): `RE Instructor` is cleared, and the card's
 * note gives the reason. The student isn't told; their status stays.
 *
 * Asked of our row first (`mayReleaseExam()`, then the reason), and asked
 * again of the card, read just before the write as the claim reads it: a
 * card that names nobody now, or someone else, is refused, and read back so
 * the page shows it as it is. Our row follows through the read-back
 * (`onCard()`), which also brings the exam post into line.
 */
export async function releaseExam(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	actor: ReleaseActor,
	reason: string
): Promise<FlowResult> {
	const who = { admin: actor.admin, teacher: { cid: actor.cid, initials: actor.initials } };
	const text = reason.trim();
	const first = releaseRefusal(mayReleaseExam(enrollment, who), text);
	if (first) return first;

	return onCard(db, env, enrollment, 'release exam', async (config, issueKey) => {
		const live = await fetchEnrollmentIssue(config, issueKey);
		const named = live?.fields?.[RE_INSTRUCTOR_FIELD]?.value?.trim() || null;
		const refusal = releaseRefusal(
			mayReleaseExam(
				{
					status: enrollment.status,
					reInstructor: named,
					reInstructorCid: heldBehind(named, enrollment.reInstructor, enrollment.reInstructorCid)
				},
				who
			),
			text
		);
		if (refusal) {
			await syncEnrollmentIssue(db, env, issueKey);
			return refusal;
		}

		await updateIssueFields(config, issueKey, { [RE_INSTRUCTOR_FIELD]: null });
		await holdExaminerCid(db, enrollment.id, null);
		await note(config, issueKey, releaseNote(actor.name, text));
		await logRequestEvent(db, {
			cid: enrollment.cid,
			event: 'exam.released',
			actor: actor.cid,
			note: `${enrollment.course}, card ${issueKey}. Reason: ${text}`
		});
	});
}

/**
 * The examiner marks the rating exam passed.
 *
 * Stamps `RE Completed` with `on` and moves the card to Certification Update,
 * where the certification is applied. A failed exam is `failExam()`.
 *
 * `on` is a facility day as for `completeTraining()`; the read-back's is the
 * record's session, not the day it was found (0038). `comment` replaces the
 * usual card note.
 */
export async function completeExam(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	actor: Actor,
	{ on, comment, reads }: StepOptions & { on: string }
): Promise<FlowResult> {
	const refusal = await resultRefusal(db, env, enrollment, actor);
	if (refusal) return refusal;

	const write: CardWrite = async (config, issueKey) => {
		await updateIssueFields(config, issueKey, { [JIRA_FIELDS.reCompleted]: on });
		await transitionIssueToStatus(config, issueKey, CERTIFICATION_UPDATE_STATUS);
		await note(config, issueKey, comment ?? `Rating exam marked complete by ${actor.name}.`);
	};
	return onCard(db, env, enrollment, 'complete exam', write, reads);
}

/**
 * The examiner records that the rating exam was not passed.
 *
 * The card moves to Needs CATP, where the TA decides what further training the
 * student needs and sends it back on the board. `Training Completed` stays as it
 * was: the move stamps `RE Failed`, and the certification hold wants `Training
 * Completed` dated after that, so the teacher dates it again once the further
 * training is done.
 *
 * RE Instructor stays on the card while it waits at Needs CATP, so the TA can see
 * who examined. It comes off when the card goes back to training — see
 * `clearReturnedExaminers()` — so the retake is claimed afresh.
 *
 * `comment` replaces the usual card note, as for `completeExam()`. `on` is the
 * exam's facility day, for a training report's session or a fail found in a
 * CTRS record: it is written as `RE Failed` before the move, and the move's
 * stamp keeps it (`fieldsForMove()`). Without it (`/teach`'s button), the move
 * stamps the day it is seen.
 */
export async function failExam(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	actor: Actor,
	{ on, comment, reads }: StepOptions & { on?: string } = {}
): Promise<FlowResult> {
	const refusal = await resultRefusal(db, env, enrollment, actor);
	if (refusal) return refusal;

	const write: CardWrite = async (config, issueKey) => {
		if (on) await updateIssueFields(config, issueKey, { [JIRA_FIELDS.reFailed]: on });
		await transitionIssueToStatus(config, issueKey, NEEDS_CATP_STATUS);
		await note(config, issueKey, comment ?? `Rating exam marked not passed by ${actor.name}.`);
	};
	return onCard(db, env, enrollment, 'fail exam', write, reads);
}

/** The TA has reviewed it: the card moves to Completed, and the request closes. */
export async function completeAudit(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	by: string
): Promise<FlowResult> {
	return onCard(db, env, enrollment, 'complete audit', async (config, issueKey) => {
		await transitionIssueToStatus(config, issueKey, COMPLETED_STATUS);
		await note(config, issueKey, `Audit completed by ${by}.`);
	});
}

/** Requests waiting on the TA: at Certification Update, oldest first. */
export async function getAuditQueue(db: Database): Promise<Enrollment[]> {
	return db
		.select()
		.from(enrollmentsTable)
		.where(
			and(eq(enrollmentsTable.status, 'certification-update'), isNull(enrollmentsTable.withdrawnAt))
		)
		.orderBy(asc(enrollmentsTable.updatedAt));
}

export type AppliedCertification = {
	/** Null when nothing was decided: the card could not be checked, or is held. */
	change: CredentialChange | null;
	/** False when the card's date could not be written; the pass is retried. */
	stamped: boolean;
	/** What the card lacks. Anything here means nothing was granted. */
	missing: CompletionEvidence[];
};

/**
 * Record that a card is held, and tell the training admins — once per distinct
 * set of missing fields, not on every pass. If the notice cannot be sent the
 * hold is not recorded, so the next pass tries again.
 */
async function holdCertification(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	missing: CompletionEvidence[]
): Promise<void> {
	const hold = formatHold(missing);
	if (hold === enrollment.certificationHold) return;

	const outcome = await notify(
		env,
		certificationHeldNotice(
			{
				name: enrollment.submittedName,
				cid: enrollment.cid,
				course: enrollment.course,
				teacher: enrollment.teacher,
				examiner: enrollment.reInstructor,
				issueKey: enrollment.jiraIssueKey,
				issueUrl: issueUrl(env?.JIRA_BASE_URL, enrollment.jiraIssueKey)
			},
			holdLabels(hold)
		)
	);
	if (outcome === 'failed') return;

	await db
		.update(enrollmentsTable)
		.set({ certificationHold: hold })
		.where(
			and(eq(enrollmentsTable.id, enrollment.id), isNull(enrollmentsTable.certificationAppliedAt))
		);
}

/**
 * Apply what a finished course earns, once.
 *
 * **Only if the card shows the course was finished** — `missingEvidence()`. The
 * card is read fresh from Jira first; one that lacks a field is held, the
 * training admins are told, and nothing is granted. It is checked again on every
 * pass, so filling the card in is all it takes to release it. With no card to
 * read (Jira not set up, or no issue key) nothing is granted either: a
 * certification is not handed out on what could not be checked.
 *
 * Then three writes, in an order that makes a retry safe:
 *
 * 1. **The credential.** Skipped when they already hold it, or hold a higher
 *    certification — `credentialChangeFor()` — so doing it twice changes nothing.
 * 2. **`Certificate Updated` on the card**, today's date. Stamped even when
 *    step 1 changed nothing: the certificate is up to date either way, and a
 *    Jira rule requiring the date before Done should not strand the card.
 * 3. **`certificationAppliedAt` on our row**, which is what stops this running
 *    again. Left null if step 2 failed, so the cron tries again.
 *
 * Granted with no actor: nobody set this by hand. The note says which course
 * and which card, and the TA's audit is the human check.
 */
export async function applyCertificationUpdate(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	now = new Date()
): Promise<AppliedCertification> {
	const config = resolveJiraConfig(env);
	if (!config || !enrollment.jiraIssueKey) return { change: null, stamped: false, missing: [] };

	// Throws when Jira cannot be reached: the pass logs it and tries again.
	const evidence = await fetchCardEvidence(config, enrollment.jiraIssueKey);
	// A student who holds the rating sat no exam: the card owes no RE field.
	const missing = missingEvidence(
		enrollment.course,
		evidence,
		await heldRating(db, enrollment.cid)
	);
	if (missing.length > 0) {
		await holdCertification(db, env, enrollment, missing);
		return { change: null, stamped: false, missing };
	}

	const held = (await getHeldCredentials(db, enrollment.cid)).map((row) => row.code);
	const change = credentialChangeFor(enrollment.course, held);

	const courseName = findCourse(enrollment.course)?.name ?? enrollment.course;
	const grant = {
		basis: 'training' as const,
		note: `Completed ${courseName}${enrollment.jiraIssueKey ? ` (${enrollment.jiraIssueKey})` : ''}`
	};

	if (change.action === 'set-certification') {
		await setCertification(db, env, enrollment.cid, change.code, null, grant);
	} else if (change.action === 'grant-endorsement') {
		await grantCredential(db, { cid: enrollment.cid, code: change.code, ...grant });
		await syncMembers(env, [enrollment.cid]);
	}

	let stamped = false;

	try {
		await updateIssueFields(config, enrollment.jiraIssueKey, {
			[JIRA_FIELDS.certificateUpdated]: toFacilityDate(now)
		});
		stamped = true;
	} catch (err) {
		console.error(
			'[training-tools] could not stamp Certificate Updated',
			enrollment.jiraIssueKey,
			err instanceof JiraError ? err.message : err
		);
	}

	if (stamped) {
		await db
			.update(enrollmentsTable)
			.set({ certificationAppliedAt: now, certificationHold: null, updatedAt: now })
			.where(
				and(eq(enrollmentsTable.id, enrollment.id), isNull(enrollmentsTable.certificationAppliedAt))
			);
	}

	return { change, stamped, missing: [] };
}

export type ExaminerPassResult = {
	/** Cards back in training that still named an examiner. */
	pending: number;
	/** Of those, how many have had it removed. */
	cleared: number;
};

/** Where a card is "back in training": anything before the exam. */
const BEFORE_THE_EXAM = ['waitlist', 'in-training'] as const;

/**
 * Remove the examiner from any card that is back in training.
 *
 * A failed exam waits at Needs CATP with its examiner still on the card; the TA
 * then sends it back into training on the board. An examiner on a card that is
 * in training would stop anyone else claiming the retake, and would be offered
 * the result buttons the moment the card reached Rating Exam again — so it
 * comes off.
 *
 * Like the certification pass, this keys on where the card **is**, not on the
 * move that put it there: however it got back, the examiner is removed. The
 * card is then read back, which clears our copy and ends the work — there is no
 * marker to keep, because "no examiner" is itself the finished state.
 */
export async function clearReturnedExaminers(
	db: Database,
	env: Partial<Env> | undefined
): Promise<ExaminerPassResult> {
	const config = resolveJiraConfig(env);
	if (!config) return { pending: 0, cleared: 0 };

	const pending = await db
		.select()
		.from(enrollmentsTable)
		.where(
			and(
				inArray(enrollmentsTable.status, [...BEFORE_THE_EXAM]),
				isNotNull(enrollmentsTable.reInstructor),
				isNotNull(enrollmentsTable.jiraIssueKey),
				isNull(enrollmentsTable.withdrawnAt)
			)
		)
		.limit(BATCH_SIZE);

	let cleared = 0;

	for (const enrollment of pending) {
		const issueKey = enrollment.jiraIssueKey!;
		try {
			await updateIssueFields(config, issueKey, { [RE_INSTRUCTOR_FIELD]: null });
			await note(
				config,
				issueKey,
				`RE Instructor ${enrollment.reInstructor} removed: back in training.`
			);
			await syncEnrollmentIssue(db, env, issueKey);
			cleared += 1;
		} catch (err) {
			console.error(
				'[training-tools] could not remove the examiner from',
				issueKey,
				err instanceof JiraError ? err.message : err
			);
		}
	}

	return { pending: pending.length, cleared };
}

export type CertificationPassResult = {
	/** Requests at Certification Update that had not had theirs applied. */
	pending: number;
	/** Of those, how many are now done. */
	applied: number;
	/** Credentials actually changed — the rest already held theirs, or higher. */
	granted: number;
};

/**
 * Apply the certification for every request that has reached Certification
 * Update without one.
 *
 * Run by the cron after the status sweep, by the webhook after a delivery, and
 * straight after a teacher or examiner completes a step here — so the usual
 * wait is seconds, and the cron is what guarantees it happens at all.
 *
 * Selecting on the status rather than hooking the transition is deliberate: it
 * does not matter how the card got there. A card held for missing fields stays
 * selected, so it is applied on the first pass after someone fills them in. One
 * request failing is logged and the rest still run.
 */
export async function applyPendingCertificationUpdates(
	db: Database,
	env: Partial<Env> | undefined,
	now = new Date()
): Promise<CertificationPassResult> {
	// A held card that was moved back off Certification Update is no longer
	// held. Forgetting it here means a second mistaken arrival is reported again.
	await db
		.update(enrollmentsTable)
		.set({ certificationHold: null })
		.where(
			and(
				isNotNull(enrollmentsTable.certificationHold),
				ne(enrollmentsTable.status, 'certification-update')
			)
		);

	const pending = await db
		.select()
		.from(enrollmentsTable)
		.where(
			and(
				eq(enrollmentsTable.status, 'certification-update'),
				isNull(enrollmentsTable.certificationAppliedAt),
				isNull(enrollmentsTable.withdrawnAt)
			)
		)
		.orderBy(asc(enrollmentsTable.updatedAt))
		.limit(BATCH_SIZE);

	let applied = 0;
	let granted = 0;

	for (const enrollment of pending) {
		try {
			const result = await applyCertificationUpdate(db, env, enrollment, now);
			if (result.stamped) applied += 1;
			if (result.change && result.change.action !== 'none') granted += 1;
		} catch (err) {
			console.error('[training-tools] certification update failed', enrollment.id, err);
		}
	}

	return { pending: pending.length, applied, granted };
}
