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
import {
	hiddenLines,
	notObservedLine,
	shownLines,
	type Gradesheet
} from '$lib/db/schema/gradesheets';
import {
	checkFinish,
	gradesheetLines,
	type FinishCheck,
	type FinishFields,
	type FinishTask
} from '$lib/lesson-finish';
import { rejudged, type FiledLesson } from '$lib/passing';

/** What a correction reads of a gradesheet. */
export type CorrectionSheet = Pick<
	Gradesheet,
	'id' | 'lessonPlanId' | 'lines' | 'minimum' | 'scale' | 'startedAt'
>;

/** Finish's fields, less Next, which a correction never changes. */
export type CorrectionFields = Omit<FinishFields, 'next'>;

/**
 * The gradesheet's lines as the tasks Finish checks: each one is graded. Its
 * hidden lines (the required tasks it left to an earlier lesson) are not
 * among them: a correction neither shows nor grades one.
 */
function tasksOf(sheet: CorrectionSheet): FinishTask[] {
	return shownLines(sheet.lines).map((line) => ({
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
	for (const line of shownLines(lines)) {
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
	for (const line of shownLines(sheet.lines)) {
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
 * filed for the request (its own earlier version among them or not). The
 * result is the one saving stores: the request judged again for this
 * correction with its `passes` (`rejudged()`), so a pass the request keeps
 * makes a lesson after the one that earned it a neutral repeat here too.
 *
 * The gradesheet's hidden lines stay part of the lesson: each is a required
 * task with no grade, so the result is incomplete where no earlier lesson
 * meets one any more, and it counts among the outstanding items. It is
 * nothing to fix: saving makes it a not observed line (`correctedLines()`),
 * which the next correction can grade.
 */
export function checkCorrection(input: {
	sheet: CorrectionSheet;
	others: readonly FiledLesson[];
	/** The request's passes (`lessonPasses`). */
	passes: Readonly<Record<string, string>>;
	/** What is graded; the gradesheet's own lines when left out. */
	grades?: Grades;
	fields: CorrectionFields;
	/** The positions offered. */
	positions: readonly string[];
	now: Date;
}): FinishCheck {
	const { sheet } = input;
	const filed = input.others.filter((lesson) => lesson.id !== sheet.id);
	const check = checkFinish({
		draftId: sheet.id,
		draftStartedAt: sheet.startedAt,
		plan: { id: sheet.lessonPlanId, time: null, tasks: tasksOf(sheet) },
		minimumPosition: sheet.minimum?.position ?? null,
		grades: input.grades ?? correctionGrades(sheet.lines),
		filed,
		// Only its result is read here, and that is worked out again below, as a correction.
		passes: {},
		// Next is not corrected, so nothing here needs the edition's plans.
		plans: [],
		settled: [],
		positions: input.positions,
		fields: { ...input.fields, next: '' },
		now: input.now
	});
	const hidden = hiddenLines(sheet.lines);
	const lesson: FiledLesson =
		hidden.length === 0
			? check.lesson
			: {
					...check.lesson,
					lines: [
						...check.lesson.lines,
						...hidden.map((line) => ({ taskId: line.taskId, required: true, mark: null }))
					]
				};
	// As saving judges it: in place of its earlier version, which keeps its place in filing order.
	const before = filed.length < input.others.length ? input.others : [...filed, lesson];
	return {
		...check,
		lesson,
		result: rejudged(before, { corrected: lesson }, input.passes).results[sheet.id],
		outstanding: check.outstanding + hidden.filter((line) => !(line.taskId in check.metBy)).length
	};
}

/**
 * The lines a correction saves, in the gradesheet's order: each line's task
 * as copied, with its new mark, reason and comment. A hidden line stays one,
 * naming the gradesheet that meets its task now (`metBy`, `checkCorrection`'s);
 * when none does, it becomes a not observed line (`notObservedLine()`), as
 * another lesson's does when a filing, a correction or a void leaves its task
 * met nowhere. A required task the correction blanked because an earlier
 * lesson meets it becomes a hidden line.
 */
export function correctedLines(
	sheet: CorrectionSheet,
	grades: Grades,
	earlier: Earlier = { repeat: false, metBefore: [] },
	metBy: Readonly<Record<string, string>> = {}
): Gradesheet['lines'] {
	const minimumPosition = sheet.minimum?.position ?? null;
	const made = new Map(
		gradesheetLines(tasksOf(sheet), grades, earlier, minimumPosition, metBy).map((line) => [
			line.taskId,
			line
		])
	);
	return sheet.lines.flatMap((line) => {
		if (line.mark === null) {
			const by = metBy[line.taskId];
			return [by === undefined ? notObservedLine(line) : { ...line, metBy: by }];
		}
		return made.get(line.taskId) ?? [];
	});
}
