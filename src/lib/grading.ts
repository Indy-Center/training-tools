/**
 * Grading a lesson: what is graded, below the minimum, "Set all to the
 * minimum" and "Mark the rest not observed", on a first lesson and a repeat.
 * Plain functions over a draft's grades, for the lesson's page and, when it
 * is filed, the server. What passes a lesson plan, a student's outstanding
 * items and their next lesson plan are decided in `$lib/passing`.
 *
 * Grades are kept by plan task id (`LessonPlanTask.id`). A grade is the
 * scale point's place, with its number and label as they were given, or not
 * observed. Each function returns new grades; none changes what it is given.
 */
import type { GradePoint, LessonPlanTask } from '$lib/server/cms/courseware-schema';

/** Why a task is below the minimum: fixed here, in this order. */
export const REASONS = ['knowledge', 'skill', 'situational-awareness', 'decision-making'] as const;
export type Reason = (typeof REASONS)[number];

/** Each reason as the page shows it. */
export const REASON_LABELS: Record<Reason, string> = {
	knowledge: 'Knowledge',
	skill: 'Skill',
	'situational-awareness': 'Situational awareness',
	'decision-making': 'Decision making'
};

/** A task's mark: a point of the edition's scale, by its place, or not observed. */
export type GradeMark = { position: number; number: number | null; label: string } | 'not-observed';

/** A lesson's grades, each by plan task id: marks, reasons (below the minimum) and comments. */
export type Grades = {
	marks: Record<string, GradeMark>;
	reasons: Record<string, Reason>;
	comments: Record<string, string>;
};

export const NO_GRADES: Grades = Object.freeze({
	marks: {},
	reasons: {},
	comments: {}
}) as Grades;

/**
 * What earlier lessons on this plan say: whether this lesson is a repeat, and
 * the plan tasks whose latest earlier grade met the minimum. Filed lessons
 * supply it (`earlierOn` in `$lib/passing`); with none it is a first lesson.
 */
export type Earlier = { repeat: boolean; metBefore: readonly string[] };

export const FIRST_LESSON: Earlier = Object.freeze({ repeat: false, metBefore: [] });

type Task = Pick<LessonPlanTask, 'id' | 'required' | 'statements'>;

const hasText = (text: string) => text.trim() !== '';

/** Whether a plan task takes a grade: it has a knowledge or a skill statement. Others are shown without. */
export function isGraded(task: Pick<LessonPlanTask, 'statements'>): boolean {
	return hasText(task.statements.knowledge) || hasText(task.statements.skill);
}

/** The plan tasks that take a grade, in the plan's order. */
export function gradedTasks<T extends Task>(tasks: readonly T[]): T[] {
	return tasks.filter(isGraded);
}

/** How many of the tasks have a grade or not observed. */
export function gradedCount(tasks: readonly Task[], grades: Grades): number {
	return tasks.filter((t) => grades.marks[t.id] !== undefined).length;
}

/** The place on the scale a grade is measured against: the plan's minimum, else the edition's. */
export function isBelowMinimum(
	mark: GradeMark | undefined,
	minimumPosition: number | null
): boolean {
	if (!mark || mark === 'not-observed' || minimumPosition === null) return false;
	return mark.position < minimumPosition;
}

/** The mark a point gives. */
export function markOf(point: Pick<GradePoint, 'position' | 'number' | 'label'>): GradeMark {
	return { position: point.position, number: point.number, label: point.label };
}

const without = <V>(record: Record<string, V>, id: string): Record<string, V> => {
	const { [id]: _gone, ...rest } = record;
	return rest;
};

/**
 * Give a task a mark. Below the minimum its reason stays; at or above it, or
 * not observed, the reason is cleared. The comment always stays.
 */
export function giveMark(
	grades: Grades,
	taskId: string,
	mark: GradeMark,
	minimumPosition: number | null
): Grades {
	return {
		marks: { ...grades.marks, [taskId]: mark },
		reasons: isBelowMinimum(mark, minimumPosition)
			? grades.reasons
			: without(grades.reasons, taskId),
		comments: grades.comments
	};
}

/** Whether a mark is a grade: a point of the scale. Not observed, like a blank, is no grade. */
export function isGrade(mark: GradeMark | null | undefined): mark is Exclude<GradeMark, string> {
	return !!mark && mark !== 'not-observed';
}

/** Whether a mark reaches the minimum: a grade not below it. Not observed and a blank never do. */
export function reachesMinimum(
	mark: GradeMark | null | undefined,
	minimumPosition: number | null
): boolean {
	return isGrade(mark) && !isBelowMinimum(mark, minimumPosition);
}

/** Whether a task in a required place is met: its grade now, or with none now, an earlier lesson's. */
function isMet(task: Task, grades: Grades, earlier: Earlier, minimumPosition: number | null) {
	const mark = grades.marks[task.id];
	if (isGrade(mark)) return reachesMinimum(mark, minimumPosition);
	return earlier.metBefore.includes(task.id);
}

/** What "Set all to the minimum" sets: every graded task; on a repeat only the outstanding items. */
export function setAllTasks<T extends Task>(tasks: readonly T[], earlier: Earlier): T[] {
	return gradedTasks(tasks).filter(
		(t) => !earlier.repeat || (t.required && !earlier.metBefore.includes(t.id))
	);
}

/** How many grades or not-observed marks "Set all" would change: it asks first when any. */
export function setAllChanges(
	tasks: readonly Task[],
	grades: Grades,
	minimum: Pick<GradePoint, 'position'>,
	earlier: Earlier
): number {
	return setAllTasks(tasks, earlier).filter((t) => {
		const mark = grades.marks[t.id];
		return mark !== undefined && (mark === 'not-observed' || mark.position !== minimum.position);
	}).length;
}

/** "Set all to the minimum": what it sets gets the minimum and loses its reason; comments stay. */
export function setAll(
	tasks: readonly Task[],
	grades: Grades,
	minimum: Pick<GradePoint, 'position' | 'number' | 'label'>,
	earlier: Earlier
): Grades {
	const marks = { ...grades.marks };
	let reasons = grades.reasons;
	for (const t of setAllTasks(tasks, earlier)) {
		marks[t.id] = markOf(minimum);
		reasons = without(reasons, t.id);
	}
	return { marks, reasons, comments: grades.comments };
}

/** "Mark the rest not observed": every graded task with no mark, but on a repeat those already met. */
export function markRest(tasks: readonly Task[], grades: Grades, earlier: Earlier): Grades {
	const marks = { ...grades.marks };
	for (const t of gradedTasks(tasks)) {
		if (marks[t.id] !== undefined) continue;
		if (earlier.repeat && earlier.metBefore.includes(t.id)) continue;
		marks[t.id] = 'not-observed';
	}
	return { ...grades, marks };
}

/**
 * The outstanding items as the lesson stands: required graded tasks not met,
 * by their grade now or, with none now, by an earlier lesson. Not observed is
 * no grade.
 */
export function outstandingItems<T extends Task>(
	tasks: readonly T[],
	grades: Grades,
	earlier: Earlier,
	minimumPosition: number | null
): T[] {
	return gradedTasks(tasks).filter(
		(t) => t.required && !isMet(t, grades, earlier, minimumPosition)
	);
}

/** On a repeat, the graded tasks met before and not marked now: what the "Already passed" chip hides. */
export function alreadyPassed<T extends Task>(
	tasks: readonly T[],
	grades: Grades,
	earlier: Earlier
): T[] {
	if (!earlier.repeat) return [];
	return gradedTasks(tasks).filter(
		(t) => earlier.metBefore.includes(t.id) && grades.marks[t.id] === undefined
	);
}

/** The grades of the tasks still in the plan: a task taken out of it takes its mark, reason and comment with it. */
export function tasksStillInPlan(grades: Grades, tasks: readonly Pick<Task, 'id'>[]): Grades {
	const ids = new Set(tasks.map((t) => t.id));
	const keep = <V>(record: Record<string, V>) =>
		Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
	return {
		marks: keep(grades.marks),
		reasons: keep(grades.reasons),
		comments: keep(grades.comments)
	};
}
