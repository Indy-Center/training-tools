/**
 * Who is told when a gradesheet is saved, voided or corrected, or an open
 * lesson discarded, by private Discord message through
 * larry (`$lib/server/notify`): the student, if they chose Discord (one who
 * chose email, or made no choice, is not messaged), with no result; and on a cover the student's assigned teacher, with the result. What
 * each says is `./notices`.
 *
 * Sent once, when the gradesheet is saved, whether or not VATUSA has it. A
 * message larry refuses, or to someone with no Discord account, is not tried
 * again, and nothing here fails the filing.
 */
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import type { LessonDraft } from '$lib/db/schema/lessons';
import type { Database } from '$lib/server/db';
import { notifyDirect, type DirectOutcome } from '$lib/server/notify';
import { getPeople } from '$lib/server/roster';
import { readTeachers, type IdentityReads } from '$lib/server/teachers';
import { teacherNamed } from '$lib/teachers';
import {
	coverMessage,
	gradesheetCorrectedMessage,
	gradesheetSavedMessage,
	gradesheetVoidedMessage,
	gradesheetVoidedTeacherMessage,
	lessonDiscardedMessage
} from './notices';

/**
 * Tell the student, if they chose Discord, that their gradesheet was
 * corrected and by whom: once, by the correction that saved it. Never throws.
 */
export async function tellGradesheetCorrected(
	db: Database,
	env: Partial<Env> | undefined,
	sheet: Gradesheet,
	request: Pick<Enrollment, 'notificationPreference'>,
	correctorCid: string
): Promise<DirectOutcome | null> {
	if (request.notificationPreference !== 'discord') return null;
	try {
		const people = await getPeople(db);
		const name = people.get(correctorCid)?.name ?? correctorCid;
		return await notifyDirect(env, sheet.cid, gradesheetCorrectedMessage(sheet, name));
	} catch (err) {
		console.error(`[training-tools] gradesheet ${sheet.id}: telling the student failed`, err);
		return null;
	}
}

/**
 * Tell those a void concerns that it was made and by whom, never why: the
 * student, if they chose Discord (and not when it was filed for the wrong
 * student, who is to see no sign of it), and the teacher who filed it, unless
 * they voided it. Never throws.
 */
export async function tellGradesheetVoided(
	db: Database,
	env: Partial<Env> | undefined,
	sheet: Gradesheet,
	request: Pick<Enrollment, 'notificationPreference' | 'submittedName' | 'jiraIssueKey'>,
	voidedByCid: string
): Promise<{ student: DirectOutcome | null; teacher: DirectOutcome | null }> {
	const told: { student: DirectOutcome | null; teacher: DirectOutcome | null } = {
		student: null,
		teacher: null
	};
	try {
		const people = await getPeople(db);
		const by = people.get(voidedByCid)?.name ?? voidedByCid;
		const studentName = people.get(sheet.cid)?.name ?? request.submittedName ?? sheet.cid;
		if (request.notificationPreference === 'discord' && !sheet.voidWrongStudent) {
			told.student = await notifyDirect(env, sheet.cid, gradesheetVoidedMessage(sheet, by));
		}
		if (sheet.teacherCid !== voidedByCid) {
			told.teacher = await notifyDirect(
				env,
				sheet.teacherCid,
				gradesheetVoidedTeacherMessage(sheet, studentName, by, request.jiraIssueKey)
			);
		}
	} catch (err) {
		console.error(
			`[training-tools] gradesheet ${sheet.id}: telling people of its void failed`,
			err
		);
	}
	return told;
}

/**
 * Tell a teacher that a training admin discarded the lesson they had open,
 * and by whom, unless they discarded it themselves (null). Never throws.
 */
export async function tellLessonDiscarded(
	db: Database,
	env: Partial<Env> | undefined,
	draft: Pick<LessonDraft, 'id' | 'teacherCid' | 'planAsStarted'>,
	request: Pick<Enrollment, 'cid' | 'submittedName' | 'jiraIssueKey'>,
	by: { cid: string; name: string }
): Promise<DirectOutcome | null> {
	if (draft.teacherCid === by.cid) return null;
	try {
		const people = await getPeople(db);
		const student = {
			name: people.get(request.cid)?.name ?? request.submittedName ?? request.cid,
			cid: request.cid
		};
		const plan = draft.planAsStarted?.plan ?? null;
		return await notifyDirect(
			env,
			draft.teacherCid,
			lessonDiscardedMessage(
				student,
				plan && { code: plan.code, title: plan.title },
				by.name,
				request.jiraIssueKey
			)
		);
	} catch (err) {
		console.error(`[training-tools] lesson draft ${draft.id}: telling its teacher failed`, err);
		return 'failed';
	}
}

/** Who was messaged, and how each message fared; null for one not sent at all. */
export type Told = { student: DirectOutcome | null; assignedTeacher: DirectOutcome | null };

/**
 * Tell the student and, on a cover, their assigned teacher that this
 * gradesheet was saved. `request` is the gradesheet's request as it stood
 * when filed: its `teacher` (the card's value) is who the student is assigned
 * to, matched as everywhere by identity's initials (`reads`). Never throws.
 */
export async function tellGradesheetSaved(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads,
	sheet: Gradesheet,
	request: Pick<
		Enrollment,
		'teacher' | 'teacherCid' | 'notificationPreference' | 'submittedName' | 'jiraIssueKey'
	>
): Promise<Told> {
	const told: Told = { student: null, assignedTeacher: null };
	try {
		const people = await getPeople(db);
		const teacherName = people.get(sheet.teacherCid)?.name ?? sheet.teacherCid;
		const studentName = people.get(sheet.cid)?.name ?? request.submittedName ?? sheet.cid;

		if (request.notificationPreference === 'discord') {
			told.student = await notifyDirect(env, sheet.cid, gradesheetSavedMessage(sheet, teacherName));
		}

		// A cover: the card names a teacher, and not the one who filed.
		if (request.teacher?.trim()) {
			const { teachers } = await readTeachers(db, reads);
			const assigned = teacherNamed(request, 'teacher', teachers);
			if (!assigned) {
				console.warn(
					`[training-tools] gradesheet ${sheet.id}: nobody to tell for the card's teacher "${request.teacher}"`
				);
			} else if (assigned.cid !== sheet.teacherCid) {
				told.assignedTeacher = await notifyDirect(
					env,
					assigned.cid,
					coverMessage(sheet, studentName, teacherName, request.jiraIssueKey)
				);
			}
		}
	} catch (err) {
		console.error(`[training-tools] gradesheet ${sheet.id}: telling people failed`, err);
	}
	return told;
}
