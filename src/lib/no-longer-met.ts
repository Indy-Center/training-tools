/**
 * What the void dialog and Correct warn of before they are confirmed: each
 * later lesson the void or the correction would make Incomplete, and each
 * task it would leave met nowhere (`madeIncomplete()` in `$lib/passing`), by
 * the names its gradesheet copied. Plain functions, for a load and a page.
 */
import type { StoredLine } from '$lib/db/schema/gradesheets';
import { madeIncomplete, type FiledLesson, type Rejudging } from '$lib/passing';

/** A lesson's plan code and the tasks that can be left met nowhere, as "number name", by task id. */
export type LessonNames = { planCode: string; tasks: Record<string, string> };

/** One line of the warning: a lesson, by its plan code and start, and a task, by its number and name. */
export type NoLongerMet = { id: string; planCode: string; startedAt: Date; task: string };

/**
 * Each gradesheet's names a warning can need: its plan code, and its required
 * lines with no grade (hidden, or not observed), which alone can be left met
 * nowhere.
 */
export function lessonNames(
	sheets: Iterable<[string, { planCode: string; lines: readonly StoredLine[] }]>
): Record<string, LessonNames> {
	const names: Record<string, LessonNames> = {};
	for (const [id, sheet] of sheets) {
		const tasks: Record<string, string> = {};
		for (const line of sheet.lines) {
			if (line.required && (line.mark === null || line.mark === 'not-observed')) {
				tasks[line.taskId] = `${line.number} ${line.name}`;
			}
		}
		names[id] = { planCode: sheet.planCode, tasks };
	}
	return names;
}

/**
 * The warning's lines for a filing, a correction or a void (`change`) of one
 * of `filed`, the request's lessons not voided, with its `passes`: one per
 * lesson and task, earliest lesson first. A lesson or task `names` lacks is
 * left out.
 */
export function noLongerMet(
	filed: readonly FiledLesson[],
	change: Rejudging,
	passes: Readonly<Record<string, string>>,
	names: Readonly<Record<string, LessonNames>>
): NoLongerMet[] {
	return madeIncomplete(filed, change, passes).flatMap(({ id, startedAt, taskIds }) => {
		const lesson = names[id];
		if (!lesson) return [];
		return taskIds.flatMap((taskId) => {
			const task = lesson.tasks[taskId];
			return task === undefined ? [] : [{ id, planCode: lesson.planCode, startedAt, task }];
		});
	});
}
