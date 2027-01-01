/**
 * Passing, outstanding and next: the one place that decides whether a lesson
 * passes its lesson plan, which plans a student has passed, what is still
 * outstanding and which lesson plan comes next. Plain functions over filed
 * lessons, for every page and job that needs an answer; nothing else compares
 * a grade with a minimum to decide any of it.
 *
 * - A lesson's result follows from every task on it (decisions/0054). Any
 *   task graded below the minimum, optional or required, makes it not passed.
 *   Otherwise a required task with no grade there, and whose latest grade in
 *   an earlier lesson doesn't reach the minimum either, makes it incomplete.
 *   Otherwise it passes. Not observed is no grade; an optional task with none
 *   changes nothing.
 * - Earlier and latest go by the lesson's start, never by when it was filed.
 * - A pass is earned once and stands after a worse repeat, which is then
 *   neutral: neither passed, not passed nor incomplete. Each lesson is judged on the lines and the
 *   minimum it was filed with, so an edit to the edition changes no result.
 * - Only the edition's own lesson plans count, and never an exam.
 *
 * A voided gradesheet counts towards nothing: leave it out of what is passed
 * in. Tasks are named by plan task id (`LessonPlanTask.id`), plans by id.
 */
import type { LessonPlan, LessonPlanTask } from '$lib/server/cms/courseware-schema';
import {
	NO_GRADES,
	gradedTasks,
	isBelowMinimum,
	isGrade,
	outstandingItems,
	reachesMinimum,
	type Earlier,
	type GradeMark,
	type Grades
} from '$lib/grading';

/**
 * One task of a lesson as its gradesheet holds it: whether the plan required
 * it then, and its mark. Null is a task left blank, which like not observed
 * is no grade: on a repeat, a required one stands on an earlier lesson. A
 * gradesheet keeps such a task as a hidden line (`MetEarlierLine`), so it is
 * judged again when that earlier lesson is corrected or voided.
 */
export type FiledLine = { taskId: string; required: boolean; mark: GradeMark | null };

/** What passing reads of a lesson: a filed gradesheet, or the one about to be filed. */
export type FiledLesson = {
	id: string;
	/** The lesson plan taught, by its id in the edition. */
	planId: string;
	/** The lesson's start, as Finish has it: what orders lessons. */
	startedAt: Date;
	/** The minimum's place on the scale as the gradesheet copied it; null when the plan had none. */
	minimumPosition: number | null;
	lines: readonly FiledLine[];
};

/**
 * A lesson's result. Incomplete is a lesson with nothing below the minimum
 * but a required task neither graded nor met earlier; like not passed, it
 * leaves the plan outstanding. Neutral is a repeat that falls short of a plan
 * already passed: neither passed, not passed nor incomplete.
 */
export type LessonResult = 'passed' | 'not-passed' | 'incomplete' | 'neutral';

type Task = Pick<LessonPlanTask, 'id' | 'required' | 'statements'>;
type Plan = Pick<LessonPlan, 'id' | 'isExam'>;
type Grade = Exclude<GradeMark, string>;

/**
 * A lesson's lines from its draft: one for each task of the plan as it is
 * now that takes a grade, blank (null) where it has no mark. A grade on a
 * task no longer in the plan is left out.
 */
export function linesOf(tasks: readonly Task[], grades: Grades): FiledLine[] {
	return gradedTasks(tasks).map((t) => ({
		taskId: t.id,
		required: t.required,
		mark: grades.marks[t.id] ?? null
	}));
}

/** Lessons by start, earliest first; those with the same start stay in the order given. */
function byStart<L extends Pick<FiledLesson, 'startedAt'>>(lessons: readonly L[]): L[] {
	return lessons
		.map((lesson, place) => ({ lesson, place }))
		.sort(
			(a, b) => a.lesson.startedAt.getTime() - b.lesson.startedAt.getTime() || a.place - b.place
		)
		.map(({ lesson }) => lesson);
}

/** Where a student stands on the lessons filed for one request. */
export type Standing = {
	/** Each lesson's result, by its id. */
	results: Record<string, LessonResult>;
	/** The lesson plans passed, by plan id: each with the id of the lesson that first earned it. */
	passedBy: Record<string, string>;
	/**
	 * Each lesson's required tasks met nowhere, by its id (`unmetOn()`); a
	 * lesson with none is not here.
	 */
	unmet: Record<string, string[]>;
};

/**
 * A lesson's required tasks with no grade on it (blank, a hidden line, or not
 * observed) that no earlier lesson meets: those whose latest earlier grade,
 * `latest`, on its plan doesn't reach its minimum. The one test of whether an
 * earlier lesson meets a task: what makes a lesson incomplete, and what a
 * repeat's hidden line shows for once it is met nowhere.
 */
function unmetOn(lesson: FiledLesson, latest: ReadonlyMap<string, Grade>): string[] {
	return lesson.lines
		.filter(
			(line) =>
				line.required &&
				!isGrade(line.mark) &&
				!reachesMinimum(latest.get(line.taskId), lesson.minimumPosition)
		)
		.map((line) => line.taskId);
}

/**
 * What a lesson's own lines make it, before a pass already earned is counted
 * (`standing()`): not passed with any grade below its minimum, which wins;
 * incomplete with a required task met nowhere (`unmet`, `unmetOn()`'s); else
 * passed.
 */
function judged(lesson: FiledLesson, unmet: readonly string[]): Exclude<LessonResult, 'neutral'> {
	if (lesson.lines.some((line) => isBelowMinimum(line.mark ?? undefined, lesson.minimumPosition))) {
		return 'not-passed';
	}
	return unmet.length > 0 ? 'incomplete' : 'passed';
}

/**
 * Every lesson's result and the plans passed, worked out afresh from the
 * lessons of one request (voided ones left out; in filing order, which
 * settles two with the same start). The one place the rule is run: what a
 * filing, a correction, a void or a start typed in earlier changes shows
 * here, so record what this says.
 *
 * `kept` is the passes the request keeps whatever the rule says now
 * (`rejudged()`), by plan id, each naming the lesson that earned it. A lesson
 * after that one which falls short of the plan is a neutral repeat, as after
 * any pass (decisions/0047); the earning lesson itself, and any before it,
 * get what the rule gives them. `passedBy` is the rule's alone, without them.
 */
export function standing(
	lessons: readonly FiledLesson[],
	kept: Readonly<Record<string, string>> = {}
): Standing {
	const results: Record<string, LessonResult> = {};
	const passedBy: Record<string, string> = {};
	const unmetBy: Record<string, string[]> = {};
	/** The plans whose kept pass was earned by a lesson already gone by. */
	const held = new Set<string>();
	/** Each plan's latest grades so far, by task. */
	const latestOn = new Map<string, Map<string, Grade>>();

	for (const lesson of byStart(lessons)) {
		const latest = latestOn.get(lesson.planId) ?? new Map<string, Grade>();
		latestOn.set(lesson.planId, latest);

		const unmet = unmetOn(lesson, latest);
		if (unmet.length > 0) unmetBy[lesson.id] = unmet;
		const own = judged(lesson, unmet);
		if (own === 'passed') {
			results[lesson.id] = 'passed';
			passedBy[lesson.planId] ??= lesson.id;
		} else {
			const passed = lesson.planId in passedBy || held.has(lesson.planId);
			results[lesson.id] = passed ? 'neutral' : own;
		}
		if (kept[lesson.planId] === lesson.id) held.add(lesson.planId);

		for (const line of lesson.lines) {
			if (isGrade(line.mark)) latest.set(line.taskId, line.mark);
		}
	}
	return { results, passedBy, unmet: unmetBy };
}

/**
 * The result of one lesson among the others filed for its request, by the
 * rule alone: the lesson being finished, or a correction, which stands in for
 * the lesson with its id.
 */
export function lessonResult(lesson: FiledLesson, filed: readonly FiledLesson[]): LessonResult {
	return standing([...filed.filter((other) => other.id !== lesson.id), lesson]).results[lesson.id];
}

/**
 * What is done to a request's gradesheets: a lesson filed, joining the
 * others; a correction, standing in for the lesson with its id; or a void.
 */
export type Rejudging = { filed: FiledLesson } | { corrected: FiledLesson } | { voided: string };

/** What a filing, a correction or a void leaves a request with. */
export type Rejudged = {
	/** Each remaining lesson's result, by its id; a voided lesson has none. */
	results: Record<string, LessonResult>;
	/** The request's passes afterwards, by plan id. */
	passes: Record<string, string>;
	/** The plans that were passed and no longer are, by id. */
	lost: string[];
	/** The plans that are passed now and were not, by id. */
	gained: string[];
};

/**
 * A request's lessons once a filing, a correction or a void is made, from
 * those not yet voided as they were (`filed`): the filed one added, the
 * corrected one in place of what it was, the voided one left out.
 */
export function changedLessons(filed: readonly FiledLesson[], change: Rejudging): FiledLesson[] {
	if ('filed' in change) {
		return [...filed.filter((lesson) => lesson.id !== change.filed.id), change.filed];
	}
	if ('voided' in change) return filed.filter((lesson) => lesson.id !== change.voided);
	return filed.map((lesson) => (lesson.id === change.corrected.id ? change.corrected : lesson));
}

/**
 * A request judged again after a filing, a correction or a void: the one
 * place any of them re-runs the rule (`standing()`), so anything that follows
 * a lesson moving between passed, not passed, incomplete and neutral, or a
 * pass being lost, reads it here. `filed` holds the request's lessons not yet
 * voided, as they were (a corrected or voided one among them; one being filed
 * not yet); `passes` is what the request has passed now.
 *
 * Each lesson's result is the rule's, worked out afresh, but that a lesson
 * falling short after the one that earned a kept pass is a neutral repeat,
 * though the rule alone would no longer give the plan that pass. **A pass stays**:
 * a plan once passed is taken away only by a correction or a void of the
 * lesson that earned it, and then only when no lesson earns it any more. A
 * filing never takes one, and neither does a correction or a void of another
 * lesson, even one the earning lesson stood on; the pass keeps naming the
 * lesson that earned it. An entry of the passes that no gradesheet of the
 * request earned stays too.
 */
export function rejudged(
	filed: readonly FiledLesson[],
	change: Rejudging,
	passes: Readonly<Record<string, string>>
): Rejudged {
	const lessons = changedLessons(filed, change);
	const changed =
		'voided' in change ? change.voided : 'corrected' in change ? change.corrected.id : null;
	// Every pass stays but one the changed lesson earned, which the rule decides again.
	const kept = Object.fromEntries(Object.entries(passes).filter(([, by]) => by !== changed));
	const { results, passedBy } = standing(lessons, kept);
	const now = { ...passedBy, ...kept };
	return {
		results,
		passes: now,
		lost: Object.keys(passes).filter((planId) => !(planId in now)),
		gained: Object.keys(now).filter((planId) => !(planId in passes))
	};
}

/**
 * The lessons a filing, a correction or a void would make Incomplete for a
 * task it leaves met nowhere: each other lesson whose result is then
 * incomplete (`rejudged()`, with the request's `passes`), with the required
 * tasks met nowhere then that some earlier lesson met before. Earliest first.
 * What the void dialog and Correct warn of before they are confirmed.
 */
export function madeIncomplete(
	filed: readonly FiledLesson[],
	change: Rejudging,
	passes: Readonly<Record<string, string>>
): { id: string; startedAt: Date; taskIds: string[] }[] {
	const own =
		'filed' in change ? change.filed.id : 'voided' in change ? change.voided : change.corrected.id;
	const lessons = changedLessons(filed, change);
	const before = standing(filed).unmet;
	const after = standing(lessons).unmet;
	const { results } = rejudged(filed, change, passes);
	return byStart(lessons).flatMap((lesson) => {
		if (lesson.id === own || results[lesson.id] !== 'incomplete') return [];
		const was = new Set(before[lesson.id] ?? []);
		const taskIds = (after[lesson.id] ?? []).filter((taskId) => !was.has(taskId));
		return taskIds.length > 0 ? [{ id: lesson.id, startedAt: lesson.startedAt, taskIds }] : [];
	});
}

/**
 * What a correction does to whether the student has the corrected lesson's
 * plan passed: lost or gained across all the request's lessons, or null when
 * it stays as it was (another lesson may still pass the plan). `passes` is
 * the request's (`lessonPasses`), so a pass kept though the rule alone
 * wouldn't give it is lost here exactly when the save loses it.
 */
export function passChange(
	filed: readonly FiledLesson[],
	corrected: FiledLesson,
	passes: Readonly<Record<string, string>>
): 'lost' | 'gained' | null {
	const { lost, gained } = rejudged(filed, { corrected }, passes);
	if (lost.includes(corrected.planId)) return 'lost';
	if (gained.includes(corrected.planId)) return 'gained';
	return null;
}

/**
 * The latest grade on each task of a plan, as marks: from the lesson that
 * started latest, or latest before `before`. Not observed and blanks are no
 * grade, so an earlier grade stands through them.
 */
export function latestGrades(
	lessons: readonly FiledLesson[],
	planId: string,
	before?: Date
): Record<string, GradeMark> {
	const marks: Record<string, GradeMark> = {};
	for (const lesson of byStart(lessons)) {
		if (lesson.planId !== planId) continue;
		if (before && lesson.startedAt.getTime() >= before.getTime()) continue;
		for (const line of lesson.lines) {
			if (isGrade(line.mark)) marks[line.taskId] = line.mark;
		}
	}
	return marks;
}

/**
 * What earlier lessons say to a lesson on this plan, for grading it
 * (`$lib/grading`): a repeat when the plan has been taught, and the tasks of
 * the plan as it is now whose latest grade reaches the minimum as it is now.
 * `before` is the lesson's start: only lessons that started earlier count.
 */
export function earlierOn(
	plan: { id: string; tasks: readonly Task[] },
	minimumPosition: number | null,
	lessons: readonly FiledLesson[],
	before?: Date
): Earlier {
	const earlier = lessons.filter(
		(lesson) =>
			lesson.planId === plan.id && (!before || lesson.startedAt.getTime() < before.getTime())
	);
	const latest = latestGrades(earlier, plan.id);
	return {
		repeat: earlier.length > 0,
		metBefore: gradedTasks(plan.tasks)
			.filter((t) => reachesMinimum(latest[t.id], minimumPosition))
			.map((t) => t.id)
	};
}

/**
 * The lesson that met each task of a plan before this one, by task id: the
 * lesson holding the task's latest grade, where that grade reaches the
 * minimum. What a repeat's hidden lines name (`gradesheetLines`); its keys
 * are the tasks `earlierOn()` calls met before. `before` is the lesson's start.
 */
export function metEarlierBy(
	planId: string,
	minimumPosition: number | null,
	lessons: readonly FiledLesson[],
	before?: Date
): Record<string, string> {
	const by: Record<string, string> = {};
	for (const lesson of byStart(lessons)) {
		if (lesson.planId !== planId) continue;
		if (before && lesson.startedAt.getTime() >= before.getTime()) continue;
		for (const line of lesson.lines) {
			if (!isGrade(line.mark)) continue;
			if (reachesMinimum(line.mark, minimumPosition)) by[line.taskId] = lesson.id;
			else delete by[line.taskId];
		}
	}
	return by;
}

/**
 * A student's outstanding items on a plan: the required tasks of the plan as
 * it is now whose latest grade is below the minimum as it is now, or that
 * have none. A passed plan can have some, after a worse repeat or an edit.
 */
export function outstandingOn<T extends Task>(
	plan: { id: string; tasks: readonly T[] },
	minimumPosition: number | null,
	lessons: readonly FiledLesson[]
): T[] {
	return outstandingItems(
		plan.tasks,
		NO_GRADES,
		earlierOn(plan, minimumPosition, lessons),
		minimumPosition
	);
}

/**
 * The passes that count: those on a lesson plan of the edition as it is now
 * that is not an exam. A plan added to the edition has none until it is
 * passed; one taken out no longer counts; an exam plan never does.
 */
export function countingPasses(plans: readonly Plan[], passed: Iterable<string>): Set<string> {
	const earned = new Set(passed);
	return new Set(plans.filter((p) => !p.isExam && earned.has(p.id)).map((p) => p.id));
}

/**
 * The plans a request has settled: its passes that count (`countingPasses()`)
 * and the plans its latest placing credited, on the same terms (a plan of the
 * edition as it is now, not an exam). What every page and job that asks
 * whether a plan is still to pass reads, so credit counts wherever a pass does.
 */
export function settledPlans(
	plans: readonly Plan[],
	request: {
		lessonPasses: Record<string, string> | null;
		creditedPlanIds: readonly string[] | null;
	}
): Set<string> {
	return countingPasses(plans, [
		...Object.keys(request.lessonPasses ?? {}),
		...(request.creditedPlanIds ?? [])
	]);
}

/**
 * How far through the course a request is: the plans it has settled
 * (`settledPlans()`) out of the edition's plans that are not exams.
 */
export function passedOf(
	plans: readonly Plan[],
	request: Parameters<typeof settledPlans>[1]
): { passed: number; of: number } {
	return {
		passed: settledPlans(plans, request).size,
		of: plans.filter((p) => !p.isExam).length
	};
}

/**
 * The lesson plans still to pass, in the course's order: every plan of the
 * edition that is not an exam and not settled (passed, or credited by
 * placing). The course can end when there are none.
 */
export function plansOutstanding<P extends Plan>(
	plans: readonly P[],
	settled: Iterable<string>
): P[] {
	const done = new Set(settled);
	return plans.filter((p) => !p.isExam && !done.has(p.id));
}

/**
 * Why a course can't end yet, from `plansOutstanding()`: "Still to pass:
 * <codes>." Null when nothing is outstanding and it may end.
 */
export function stillToPass(outstanding: readonly { code: string }[]): string | null {
	if (outstanding.length === 0) return null;
	return `Still to pass: ${outstanding.map((p) => p.code).join(', ')}.`;
}

/**
 * Where a student stands on one lesson plan: credited by placing, else
 * passed, else its latest lesson's result, else not started.
 */
export type PlanStanding = LessonResult | 'credited' | 'not-started';

/**
 * A filed lesson as a page reads it: its plan, its start and the result its
 * gradesheet stores (`gradesheets.result`, the one source of a result).
 */
export type StoredLesson = Pick<FiledLesson, 'id' | 'planId' | 'startedAt'> & {
	result: LessonResult;
};

/**
 * Each lesson plan of the edition that is not an exam, in the course's order,
 * with how many lessons were filed on it and where the student stands on it:
 * credited when the latest placing credited it, though a lesson was filed on
 * it too; passed when a counting pass is `passed` (`countingPasses()`);
 * otherwise the result of its latest lesson by start, otherwise not started.
 * `lessons` are the request's, voided ones left out, each with its result as
 * its gradesheet stores it: nothing is judged again here.
 */
export function planStandings<P extends Plan>(
	plans: readonly P[],
	lessons: readonly StoredLesson[],
	passed: Iterable<string>,
	credited: Iterable<string> = []
): { plan: P; lessons: number; standing: PlanStanding }[] {
	const counted = countingPasses(plans, passed);
	const credit = new Set(credited);
	const ordered = byStart(lessons);
	return plans
		.filter((plan) => !plan.isExam)
		.map((plan) => {
			const on = ordered.filter((lesson) => lesson.planId === plan.id);
			const latest = on.at(-1);
			return {
				plan,
				lessons: on.length,
				standing: credit.has(plan.id)
					? 'credited'
					: counted.has(plan.id)
						? 'passed'
						: latest
							? latest.result
							: 'not-started'
			};
		});
}

/**
 * The lesson plans placing at `planId` credits as passed: every plan of the
 * edition before it, in the course's order, that is not an exam. None when the
 * plan is not in the edition.
 */
export function creditedBefore(plans: readonly Plan[], planId: string): string[] {
	const place = plans.findIndex((p) => p.id === planId);
	if (place === -1) return [];
	return plans
		.slice(0, place)
		.filter((p) => !p.isExam)
		.map((p) => p.id);
}

/** Whether a plan may be set as next: any lesson plan of the edition that is not an exam. */
export function mayBeNext(plans: readonly Plan[], planId: string): boolean {
	return plans.some((p) => p.id === planId && !p.isExam);
}

/**
 * The next lesson plan Finish offers first. On a pass, the plan that follows
 * the one taught, exams skipped, or after the last the first still
 * outstanding. Otherwise the one taught again. When the plan taught is no
 * longer in the edition, whatever the result, the first plan still
 * outstanding. Null only when nothing is left to teach (a pass that leaves
 * nothing outstanding, or a completed course).
 *
 * `plans` is the edition's in the course's order; `settled` the plans passed
 * or credited before this lesson.
 */
export function nextPreset<P extends Plan>(
	plans: readonly P[],
	taughtPlanId: string,
	result: LessonResult,
	settled: Iterable<string>
): P | null {
	const place = plans.findIndex((p) => p.id === taughtPlanId);
	if (place === -1) return plansOutstanding(plans, settled)[0] ?? null;
	if (result !== 'passed') return plans[place].isExam ? null : plans[place];
	return (
		plans.slice(place + 1).find((p) => !p.isExam) ??
		plansOutstanding(plans, [...settled, taughtPlanId])[0] ??
		null
	);
}
