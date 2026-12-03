/**
 * What a gradesheet tells people, as notices: the training admins' alert that
 * one isn't on VATUSA, and the private messages sent when one is saved. Pure;
 * who is told, and when, is `./vatusa-filing` (the alert) and `./told` (the
 * messages).
 */
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import { formatCardDate } from '$lib/format';
import { RESULT_LABELS, gradesheetLink } from '$lib/gradesheet-ctrs';
import { CRON_INTERVAL_MINUTES } from '$lib/job-health';
import { toFacilityDate } from '$lib/server/jira/progress';
import type { DirectNotice, Notice } from '$lib/server/notify';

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

/** What a student's assigned teacher is told when another teacher covered a lesson: with the result. */
export function coverMessage(sheet: Sheet, studentName: string, teacherName: string): DirectNotice {
	return {
		title: `${studentName} was taught ${sheet.planCode} by ${teacherName}`,
		summary: `${teacherName} covered a lesson with your student ${studentName} and filed its gradesheet.`,
		...open(sheet),
		fields: [
			{ label: 'Student', value: `${studentName} (${sheet.cid})` },
			{ label: 'Lesson plan', value: plan(sheet) },
			{ label: 'Teacher', value: teacherName },
			{ label: 'Result', value: RESULT_LABELS[sheet.result] },
			...next(sheet)
		]
	};
}
