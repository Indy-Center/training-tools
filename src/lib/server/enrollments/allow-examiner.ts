/**
 * Allowing an examiner: a training admin lets one teacher who gave more than
 * 40% of the training examine this request's exam (decisions/0049, confirming
 * the Deputy Director Training Services approved it). `staffActions
 * .allowExaminer` in `student-actions.ts` is the action; `mayExamine()` in
 * `./examiners.ts` is what reads the allowance, in all six places it judges an
 * examiner.
 *
 * - Kept on the request (`enrollments.allowedExaminers`) with who and when, and
 *   noted on the card. The exam's post isn't sent again and nobody is messaged.
 * - Several may be allowed. Nothing withdraws one: Edit card changes the
 *   examiner instead.
 * - Gone when the card leaves Rating Exam, however (`clearAllowedExaminers()`
 *   in `./examiners.ts`, which status sync and withdrawing call).
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { logRequestEvent } from '$lib/server/activity';
import { resolveJiraConfig } from '$lib/server/jira/client';
import { getPeople } from '$lib/server/roster';
import {
	getAllCurrentQualifications,
	readTeachers,
	type IdentityReads
} from '$lib/server/teachers';
import { note } from './completion';
import { mayExamine } from './examiners';
import { readTrainingShares, type TrainingShares } from './training-share';

export const CHOOSE_TEACHER = 'Choose a teacher.';
export const CONFIRM_APPROVAL = 'Confirm the approval first.';
const NOT_AT_EXAM = 'That request is no longer at Rating Exam. Reload the page.';
/** The refusal when another admin allowed an examiner since this one's page was read. */
const justAllowed = (enrollment: Pick<Enrollment, 'submittedName'>) =>
	`${enrollment.submittedName}'s examiner was just allowed by someone else.`;

export type ExaminerChoice = { cid: string; name: string };

/**
 * The teachers a training admin may allow: active on the roster, evaluating
 * the course, not the student, refused by the rule now (`shares`), and not
 * allowed already. Empty when identity can't be asked: nobody is offered.
 */
export async function examinerChoices(
	db: Database,
	reads: IdentityReads,
	enrollment: Enrollment,
	shares: TrainingShares
): Promise<ExaminerChoice[]> {
	const [{ teachers }, levels, people] = await Promise.all([
		readTeachers(db, reads),
		getAllCurrentQualifications(db),
		getPeople(db)
	]);
	// Judged as if nobody were allowed: who the rule refuses by itself.
	const bare = { ...enrollment, allowedExaminers: null };
	const allowed = new Set((enrollment.allowedExaminers ?? []).map((a) => a.cid));
	const choices: ExaminerChoice[] = [];
	for (const teacher of teachers) {
		if (allowed.has(teacher.cid)) continue;
		const answer = await mayExamine(
			bare,
			{ part: 'candidate', teacher, levels: levels.get(teacher.cid) ?? new Map() },
			shares
		);
		if (answer.ok || (answer.reason !== 'over' && answer.reason !== 'assigned-teacher')) continue;
		choices.push({ cid: teacher.cid, name: people.get(teacher.cid)?.name ?? teacher.cid });
	}
	return choices.sort((a, b) => a.name.localeCompare(b.name));
}

export type AllowResult =
	{ ok: true; teacher: string } | { ok: false; status: 400 | 409; message: string };

/**
 * Allow `teacherCid` to examine. The request's stage and the admin's role are
 * the caller's to have checked. A teacher and the confirmation are required,
 * and the teacher must be one `examinerChoices()` offers, by the shares read
 * live now. A teacher already allowed, or a write that finds the allowances
 * changed since they were read while the request is still at Rating Exam, is
 * another admin's allowing at the same time: refused (409) as just allowed by
 * someone else; the page reloads on any refusal.
 */
export async function allowExaminer(
	env: Partial<Env> | undefined,
	db: Database,
	reads: IdentityReads,
	enrollment: Enrollment,
	input: { teacherCid: string; confirmed: boolean; by: { cid: string; name: string }; now: Date }
): Promise<AllowResult> {
	if (!input.teacherCid) return { ok: false, status: 400, message: CHOOSE_TEACHER };
	if (!input.confirmed) return { ok: false, status: 400, message: CONFIRM_APPROVAL };

	if (enrollment.allowedExaminers?.some((allowed) => allowed.cid === input.teacherCid)) {
		return { ok: false, status: 409, message: justAllowed(enrollment) };
	}

	const { shares } = await readTrainingShares(db, env ?? {}, enrollment);
	const choices = await examinerChoices(db, reads, enrollment, shares);
	const chosen = choices.find((choice) => choice.cid === input.teacherCid);
	if (!chosen) return { ok: false, status: 400, message: CHOOSE_TEACHER };

	const entry = { cid: chosen.cid, by: input.by.cid, at: input.now.getTime() };
	const written = await db
		.update(enrollmentsTable)
		.set({ allowedExaminers: [...(enrollment.allowedExaminers ?? []), entry] })
		.where(
			and(
				eq(enrollmentsTable.id, enrollment.id),
				eq(enrollmentsTable.status, 'rating-exam'),
				// Nobody else has allowed anyone since the page read it.
				enrollment.allowedExaminers?.length
					? sql`json_array_length(${enrollmentsTable.allowedExaminers}) = ${enrollment.allowedExaminers.length}`
					: sql`${enrollmentsTable.allowedExaminers} is null`
			)
		)
		.returning({ id: enrollmentsTable.id });
	if (written.length === 0) {
		const current = await db.query.enrollmentsTable.findFirst({
			columns: { status: true },
			where: eq(enrollmentsTable.id, enrollment.id)
		});
		const message = current?.status === 'rating-exam' ? justAllowed(enrollment) : NOT_AT_EXAM;
		return { ok: false, status: 409, message };
	}

	await logRequestEvent(db, {
		cid: enrollment.cid,
		event: 'exam.examiner-allowed',
		actor: input.by.cid,
		note: chosen.name,
		at: input.now
	});

	// Noted only: the allowance stands though Jira can't be reached.
	const config = resolveJiraConfig(env);
	if (config && enrollment.jiraIssueKey) {
		await note(
			config,
			enrollment.jiraIssueKey,
			`${chosen.name} allowed to examine by ${input.by.name}, who confirmed the Deputy Director Training Services approved it.`
		);
	}
	return { ok: true, teacher: chosen.name };
}
