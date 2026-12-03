/**
 * Correcting a gradesheet (`/gradesheets/[id]/correct`): its fields checked
 * under Finish's rules (`checkFinish`), against the tasks, scale and minimum
 * the gradesheet copied, never the CMS's. Plain functions, for the page and
 * its action alike.
 */
import {
	REASONS,
	markOf,
	type Earlier,
	type GradeMark,
	type Grades,
	type Reason
} from '$lib/grading';
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import {
	checkFinish,
	gradesheetLines,
	type FinishCheck,
	type FinishFields,
	type FinishTask
} from '$lib/lesson-finish';
import type { FiledLesson } from '$lib/passing';

/** What a correction reads of a gradesheet. */
export type CorrectionSheet = Pick<
	Gradesheet,
	'id' | 'lessonPlanId' | 'lines' | 'minimum' | 'scale' | 'startedAt'
>;

/** Finish's fields, less Next, which a correction never changes. */
export type CorrectionFields = Omit<FinishFields, 'next'>;

/** The gradesheet's lines as the tasks Finish checks: each one is graded. */
function tasksOf(sheet: CorrectionSheet): FinishTask[] {
	return sheet.lines.map((line) => ({
		id: line.taskId,
		number: line.number,
		name: line.name,
		required: line.required,
		// Only graded tasks are lines.
		statements: { knowledge: 'graded', skill: '' }
	}));
}

/** The grades a gradesheet's lines hold, as the form starts from them. */
export function correctionGrades(lines: Gradesheet['lines']): Grades {
	const grades: Grades = { marks: {}, reasons: {}, comments: {} };
	for (const line of lines) {
		grades.marks[line.taskId] = line.mark;
		if (line.reason) grades.reasons[line.taskId] = line.reason;
		if (line.comment) grades.comments[line.taskId] = line.comment;
	}
	return grades;
}

/**
 * The grades a correction form sent: `mark-<task>` is a place on the
 * gradesheet's own scale or `no` (not observed), `reason-<task>` a reason and
 * `comment-<task>` the comment. A task with no mark, or a place the scale
 * lacks, is left blank.
 */
export function gradesFromForm(sheet: CorrectionSheet, form: FormData): Grades {
	const grades: Grades = { marks: {}, reasons: {}, comments: {} };
	const text = (name: string) => {
		const value = form.get(name);
		return typeof value === 'string' ? value : '';
	};
	for (const line of sheet.lines) {
		const given = text(`mark-${line.taskId}`);
		let mark: GradeMark | null = null;
		if (given === 'no') mark = 'not-observed';
		else {
			const point = sheet.scale.find((p) => String(p.position) === given);
			if (point) mark = markOf(point);
		}
		if (mark !== null) grades.marks[line.taskId] = mark;
		const reason = text(`reason-${line.taskId}`);
		if ((REASONS as readonly string[]).includes(reason)) {
			grades.reasons[line.taskId] = reason as Reason;
		}
		if (text(`comment-${line.taskId}`) !== '')
			grades.comments[line.taskId] = text(`comment-${line.taskId}`);
	}
	return grades;
}

/**
 * The correction, checked as Finish checks a lesson: what is left to fix,
 * each field's refusal, and the lesson's result among `others`, the lessons
 * filed for the request. Its own earlier version is left out of them.
 */
export function checkCorrection(input: {
	sheet: CorrectionSheet;
	others: readonly FiledLesson[];
	/** What is graded; the gradesheet's own lines when left out. */
	grades?: Grades;
	fields: CorrectionFields;
	/** The positions offered. */
	positions: readonly string[];
	now: Date;
}): FinishCheck {
	const { sheet } = input;
	return checkFinish({
		draftId: sheet.id,
		draftStartedAt: sheet.startedAt,
		plan: { id: sheet.lessonPlanId, time: null, tasks: tasksOf(sheet) },
		minimumPosition: sheet.minimum?.position ?? null,
		grades: input.grades ?? correctionGrades(sheet.lines),
		filed: input.others.filter((lesson) => lesson.id !== sheet.id),
		// Next is not corrected, so nothing here needs the edition's plans.
		plans: [],
		settled: [],
		positions: input.positions,
		fields: { ...input.fields, next: '' },
		now: input.now
	});
}

/** The lines a correction saves: each line's task as copied, with its new mark, reason and comment. */
export function correctedLines(
	sheet: CorrectionSheet,
	grades: Grades,
	earlier: Earlier = { repeat: false, metBefore: [] }
): Gradesheet['lines'] {
	const minimumPosition = sheet.minimum?.position ?? null;
	return gradesheetLines(tasksOf(sheet), grades, earlier, minimumPosition);
}
