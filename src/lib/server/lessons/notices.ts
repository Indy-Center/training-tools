/**
 * What a gradesheet tells people, as notices: the training admins' alerts that
 * one isn't on VATUSA or that Jira refused its card's move, and the private
 * messages sent when one is saved. Pure; who is told, and when, is
 * `./vatusa-filing` and `./card-moves` (the alerts) and `./told` (the
 * messages).
 */
import { enrollmentPagePath } from '$lib/card-page';
import { SITE_URL } from '$lib/config';
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import { formatCardDate } from '$lib/format';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { RESULT_LABELS } from '$lib/lesson-result';
import { CRON_INTERVAL_MINUTES } from '$lib/job-health';
import { teacherStudentField } from '$lib/server/enrollments/notices';
import { toFacilityDate } from '$lib/server/jira/progress';
import type { DirectNotice, Notice } from '$lib/server/notify';
import type { RefusedCardMove } from './card-moves';

/** Why a gradesheet not on VATUSA needs a training admin. */
export type NotOnVatusaReason =
	/** Its notes are `by` bytes over VATUSA's limit, so it is never sent. */
	| { is: 'too-long'; by: number }
	/** Saved an hour ago or more; `message` is why the latest try didn't file it, if one was made. */
	| { is: 'unfiled'; message: string | null };

/** The reason as Health and the alert word it, without VATUSA's message. */
export function notOnVatusaText(why: NotOnVatusaReason): string {
	return why.is === 'too-long'
		? `Too long for VATUSA by about ${why.by.toLocaleString('en-US')} characters. Shorten the comments, then it is filed.`
		: `Not filed after an hour; retried every ${CRON_INTERVAL_MINUTES} minutes`;
}

type Sheet = Pick<
	Gradesheet,
	| 'id'
	| 'cid'
	| 'planCode'
	| 'planTitle'
	| 'startedAt'
	| 'result'
	| 'nextPlanCode'
	| 'nextPlanTitle'
>;

const plan = (sheet: Sheet) => `${sheet.planCode} ${sheet.planTitle}`;

const next = (sheet: Sheet) =>
	sheet.nextPlanCode
		? [{ label: 'Next', value: `${sheet.nextPlanCode} ${sheet.nextPlanTitle ?? ''}`.trim() }]
		: [];

/** The gradesheet's page, which the notice's title links to. */
const open = (sheet: Sheet) => ({ link: gradesheetLink(sheet.id) });

/**
 * The training admins' alert for a gradesheet not on VATUSA: the student, the
 * lesson plan, the lesson's facility day, what VATUSA said, and the link.
 */
export function notOnVatusaNotice(
	sheet: Sheet,
	studentName: string,
	why: NotOnVatusaReason
): Notice {
	const text = notOnVatusaText(why);
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Gradesheet not on VATUSA: ${studentName}, ${sheet.planCode}`,
		summary: why.is === 'too-long' ? text : `${text}.`,
		...open(sheet),
		fields: [
			{ label: 'Student', value: `${studentName} (${sheet.cid})` },
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Lesson', value: formatCardDate(toFacilityDate(sheet.startedAt), 'long') },
			...(why.is === 'unfiled' && why.message ? [{ label: 'VATUSA said', value: why.message }] : [])
		]
	};
}

/**
 * The training admins' alert for a voided gradesheet whose record VATUSA
 * hasn't let go of an hour after the void: the student, the lesson plan, the
 * lesson's facility day, what VATUSA said, and the link.
 */
export function deleteNotDoneNotice(
	sheet: Sheet,
	studentName: string,
	message: string | null
): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Voided gradesheet still on VATUSA: ${studentName}, ${sheet.planCode}`,
		summary: `VATUSA hasn't deleted the record after an hour; retried every ${CRON_INTERVAL_MINUTES} minutes.`,
		...open(sheet),
		fields: [
			{ label: 'Student', value: `${studentName} (${sheet.cid})` },
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Lesson', value: formatCardDate(toFacilityDate(sheet.startedAt), 'long') },
			...(message ? [{ label: 'VATUSA said', value: message }] : [])
		]
	};
}

/**
 * What a student, or the teacher who filed it, is told when a gradesheet is
 * voided: never the reason, which is for staff, and no result.
 */
export function gradesheetVoidedMessage(sheet: Sheet, voidedByName: string): DirectNotice {
	return {
		title: `Your gradesheet for ${sheet.planCode} was voided`,
		summary: `${voidedByName} voided the gradesheet for ${plan(sheet)}. It doesn't count.`,
		...open(sheet),
		fields: [
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Voided by', value: voidedByName }
		]
	};
}

/**
 * What the teacher who filed a gradesheet is told when it is voided, naming
 * the student, linked to the request's page (`issueKey`, null with no card).
 */
export function gradesheetVoidedTeacherMessage(
	sheet: Sheet,
	studentName: string,
	voidedByName: string,
	issueKey: string | null
): DirectNotice {
	return {
		title: `Your gradesheet for ${studentName}, ${sheet.planCode}, was voided`,
		summary: `${voidedByName} voided the gradesheet you filed for ${studentName}: ${plan(sheet)}. It doesn't count.`,
		...open(sheet),
		fields: [
			{ label: 'Student', value: teacherStudentField(studentName, sheet.cid, issueKey) },
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Voided by', value: voidedByName }
		]
	};
}

/**
 * What a teacher is told when a training admin discards the lesson they had
 * open: the student (linked to the request's page, `issueKey`, null with no
 * card), its lesson plan (`plan`, code and title; null when it wasn't kept at
 * Start), and who discarded it. Never its content. Linked to `/teach`.
 */
export function lessonDiscardedMessage(
	student: { name: string; cid: string },
	plan: { code: string; title: string } | null,
	discardedByName: string,
	issueKey: string | null
): DirectNotice {
	const planText = plan ? `${plan.code} ${plan.title}` : null;
	return {
		title: plan
			? `Your open lesson with ${student.name}, ${plan.code}, was discarded`
			: `Your open lesson with ${student.name} was discarded`,
		summary: `${discardedByName} discarded the lesson you had open with ${student.name}${planText ? `: ${planText}` : ''}. Its grades and comments are deleted, and nothing was filed.`,
		link: `${SITE_URL}/teach`,
		fields: [
			{ label: 'Student', value: teacherStudentField(student.name, student.cid, issueKey) },
			...(planText ? [{ label: 'Lesson plan', value: planText }] : []),
			{ label: 'Discarded by', value: discardedByName }
		]
	};
}

/**
 * The training admins' alert for a card move Jira has refused for an hour:
 * the student, the card, the lesson plan, the lesson's facility day, Jira's
 * message, and the card's page.
 */
export function cardMoveRefusedNotice(move: RefusedCardMove): Notice {
	const { sheet, student, issueKey } = move;
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Card move Jira refused: ${student.name}, ${issueKey ?? sheet.planCode}`,
		summary: `To ${move.to}, after ${sheet.planCode}; refused for an hour, retried every ${CRON_INTERVAL_MINUTES} minutes.`,
		...(issueKey
			? { link: `${SITE_URL}${enrollmentPagePath(student.cid, issueKey)}` }
			: open(sheet)),
		fields: [
			{ label: 'Student', value: `${student.name} (${student.cid})` },
			...(issueKey ? [{ label: 'Card', value: issueKey }] : []),
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Lesson', value: formatCardDate(toFacilityDate(sheet.startedAt), 'long') },
			...(move.message ? [{ label: 'Jira said', value: move.message }] : [])
		]
	};
}

/** What the student is told when their gradesheet is saved: never the result. */
export function gradesheetSavedMessage(sheet: Sheet, teacherName: string): DirectNotice {
	return {
		title: `Your gradesheet for ${sheet.planCode} is ready`,
		summary: `${teacherName} filed your gradesheet for ${plan(sheet)}.`,
		...open(sheet),
		fields: [
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Teacher', value: teacherName },
			...next(sheet)
		]
	};
}

/**
 * What a student's assigned teacher is told when another teacher covered a
 * lesson: with the result, and the student linked to the request's page
 * (`issueKey`, null with no card).
 */
export function coverMessage(
	sheet: Sheet,
	studentName: string,
	teacherName: string,
	issueKey: string | null
): DirectNotice {
	return {
		title: `${studentName} was taught ${sheet.planCode} by ${teacherName}`,
		summary: `${teacherName} covered a lesson with your student ${studentName} and filed its gradesheet.`,
		...open(sheet),
		fields: [
			{ label: 'Student', value: teacherStudentField(studentName, sheet.cid, issueKey) },
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Teacher', value: teacherName },
			{ label: 'Result', value: RESULT_LABELS[sheet.result] },
			...next(sheet)
		]
	};
}

/**
 * What the student is told when their gradesheet is corrected, and by whom.
 * Like the one for saving it, it never gives the result.
 */
export function gradesheetCorrectedMessage(sheet: Sheet, correctorName: string): DirectNotice {
	return {
		title: `Your gradesheet for ${sheet.planCode} was corrected`,
		summary: `${correctorName} corrected your gradesheet for ${plan(sheet)}.`,
		...open(sheet),
		fields: [
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Corrected by', value: correctorName }
		]
	};
}

/**
 * The training admins' alert for a correction VATUSA hasn't taken for an
 * hour: the student, the lesson plan, the lesson's facility day, what VATUSA
 * said, and the link.
 */
export function updateNotOnVatusaNotice(
	sheet: Sheet,
	studentName: string,
	message: string | null
): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Gradesheet correction not on VATUSA: ${studentName}, ${sheet.planCode}`,
		summary: `VATUSA hasn't taken the correction after an hour; retried every ${CRON_INTERVAL_MINUTES} minutes.`,
		...open(sheet),
		fields: [
			{ label: 'Student', value: `${studentName} (${sheet.cid})` },
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Lesson', value: formatCardDate(toFacilityDate(sheet.startedAt), 'long') },
			...(message ? [{ label: 'VATUSA said', value: message }] : [])
		]
	};
}

/**
 * The training admins' alert that a corrected gradesheet's record is gone
 * from VATUSA. It isn't filed again.
 */
export function recordMissingNotice(sheet: Sheet, studentName: string): Notice {
	const day = formatCardDate(toFacilityDate(sheet.startedAt), 'long');
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Gradesheet record missing on VATUSA: ${studentName}, ${sheet.planCode}`,
		summary: `${studentName}'s gradesheet for ${plan(sheet)} on ${day} was corrected here, but VATUSA no longer has its record. It wasn't filed again.`,
		...open(sheet),
		fields: [
			{ label: 'Student', value: `${studentName} (${sheet.cid})` },
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Lesson', value: day }
		]
	};
}
