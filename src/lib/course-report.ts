/**
 * A course's report, or one student's: averages, reasons and times over the
 * gradesheets of one edition. Plain functions over filed lessons, for
 * `/stats/courses/[code]` and a request's page; training admins' alone.
 *
 * - Voided gradesheets and tests (filed in VATUSA's test mode) count in
 *   nothing, nor does another edition's or an exam plan's lesson.
 * - An average is over each student's grade on each task of each plan, once:
 *   their first attempt (the first graded one, by the lesson's start) and their
 *   latest grade. Not observed is no grade. Below the minimum is
 *   `isBelowMinimum()`'s, against the minimum the lesson was filed with.
 * - Tasks are grouped by the gradesheet's plan task id, named by the copy in
 *   the latest lesson by start; task groups are the first part of the number.
 * - Times: a plan's students are those with a lesson on it; a module's or the
 *   course's, those who passed the whole of it: a plan is passed when it is
 *   among the request's kept passes (`passes`), as the request's page reads it.
 *   The whole is the edition's plans as it is now: a plan taken out keeps its own
 *   row and counts in no module's or the course's.
 *
 * A "student" is the key each lesson is given: a request for a course's report.
 */
import type { Catalogue, CourseEdition } from '$lib/server/cms/courseware-schema';
import { REASONS, isBelowMinimum, isGrade, type Reason } from '$lib/grading';
import type { FiledLesson } from '$lib/passing';
import type { GradesheetLine } from '$lib/db/schema/gradesheets';

/**
 * Shown instead of a report while its edition can't be read (the CMS down, no
 * copy kept): without the outline, exam lessons can't be told from the rest.
 */
export const REPORT_UNREADABLE = "The course report can't be read right now.";

/**
 * One task of a lesson, as its gradesheet copied it. A null mark is a repeat's
 * hidden line (a required task left to an earlier lesson): passing reads it,
 * and no average, count or reason does.
 */
export type ReportLine = Pick<GradesheetLine, 'taskId' | 'number' | 'name' | 'required'> & {
	mark: GradesheetLine['mark'] | null;
	reason: GradesheetLine['reason'];
};

/** A filed lesson, as the report reads it; passing reads it too (`FiledLesson`). */
export type ReportLesson = Omit<FiledLesson, 'lines'> & {
	/** Whose lesson it was: what "each student" counts by. */
	student: string;
	planCode: string;
	planTitle: string;
	editionId: string;
	durationMinutes: number;
	voided: boolean;
	/** Filed in VATUSA's test mode. */
	test: boolean;
	lines: readonly ReportLine[];
};

/** What the report reads of the edition as the CMS has it now: modules, plans, task areas' names. */
export type ReportOutline = {
	modules: {
		title: string;
		plans: { id: string; code: string; time: number | null; isExam: boolean }[];
	}[];
	/** Each top-level task's name, by its number. */
	areas: Record<string, string>;
};

/** An edition and the catalogue as the report reads them; null when the edition can't be read. */
export function outlineOf(
	edition: CourseEdition | null,
	catalogue: Pick<Catalogue, 'tasks'> | null
): ReportOutline | null {
	if (!edition) return null;
	return {
		modules: edition.modules.map((module) => ({
			title: module.title,
			plans: module.lessonPlans.map((plan) => ({
				id: plan.id,
				code: plan.code,
				time: plan.time,
				isExam: plan.isExam
			}))
		})),
		areas: Object.fromEntries(
			(catalogue?.tasks ?? []).filter((t) => t.parentId === null).map((t) => [t.number, t.name])
		)
	};
}

/** The lessons that count: the edition's, not voided, not tests, and not on an exam plan. */
export function countedLessons(
	lessons: readonly ReportLesson[],
	editionId: string,
	outline: ReportOutline | null = null
): ReportLesson[] {
	const exams = new Set(
		(outline?.modules ?? []).flatMap((m) => m.plans.filter((p) => p.isExam).map((p) => p.id))
	);
	return lessons.filter(
		(l) => l.editionId === editionId && !l.voided && !l.test && !exams.has(l.planId)
	);
}

/** First attempts beside latest grades: averages, how many, and how many were below at first. */
export type Summary = {
	first: number | null;
	latest: number | null;
	grades: number;
	below: number;
};

/** A row of the averages: the course (0), a module (1), a plan (2), a task group (3) or a task (4). */
export type AverageRow = {
	key: string;
	label: string;
	depth: number;
	summary: Summary;
	children: AverageRow[];
};

export type ReasonRow = { label: string; counts: Record<Reason, number>; all: number };

export type BelowRow = {
	task: string;
	below: number;
	students: number;
	/** The reason given most often, every attempt; null when none was. */
	reason: Reason | null;
};

/** Minutes: planned (null when the CMS doesn't say), the averages, and how many students. */
export type TimeRow = {
	label: string;
	depth: number;
	planned: number | null;
	first: number | null;
	total: number | null;
	students: number;
};

export type Report = {
	averages: AverageRow;
	reasons: ReasonRow[];
	mostOftenBelow: BelowRow[];
	times: TimeRow[];
	lessons: number;
	students: number;
};

/** One student's grades on one task of one plan, attempts in order. */
type Entry = {
	student: string;
	planId: string;
	taskId: string;
	first: Summary['first'];
	latest: Summary['latest'];
	belowAtFirst: boolean;
	reasons: Reason[];
};

const mean = (values: number[]) =>
	values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** Lessons by start, earliest first; those with the same start stay in the order given. */
function byStart<L extends { startedAt: Date }>(lessons: readonly L[]): L[] {
	return lessons
		.map((lesson, place) => ({ lesson, place }))
		.sort(
			(a, b) => a.lesson.startedAt.getTime() - b.lesson.startedAt.getTime() || a.place - b.place
		)
		.map(({ lesson }) => lesson);
}

function summarise(entries: readonly Entry[]): Summary {
	const numbers = (pick: (e: Entry) => number | null) =>
		entries.map(pick).filter((v): v is number => v !== null);
	return {
		first: mean(numbers((e) => e.first)),
		latest: mean(numbers((e) => e.latest)),
		grades: entries.length,
		below: entries.filter((e) => e.belowAtFirst).length
	};
}

/** Each reason given below the minimum on these lines, every attempt. */
function reasonsOf(lessons: readonly ReportLesson[]): Reason[] {
	return lessons.flatMap((lesson) =>
		lesson.lines.flatMap((line) =>
			line.reason && line.mark !== null && isBelowMinimum(line.mark, lesson.minimumPosition)
				? [line.reason]
				: []
		)
	);
}

function countReasons(reasons: readonly Reason[]): Pick<ReasonRow, 'counts' | 'all'> {
	const counts = Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<Reason, number>;
	for (const reason of reasons) counts[reason] += 1;
	return { counts, all: reasons.length };
}

/** The reason given most often; a tie goes to the one listed first. */
function usualReason(reasons: readonly Reason[]): Reason | null {
	const { counts } = countReasons(reasons);
	let best: Reason | null = null;
	for (const reason of REASONS) if (counts[reason] > (best ? counts[best] : 0)) best = reason;
	return best;
}

/**
 * The report on these lessons (`countedLessons()` first). `label` names the
 * course's rows; `minStudents` is how many students a task needs to be listed
 * as most often below.
 */
export function courseReport(
	lessons: readonly ReportLesson[],
	outline: ReportOutline | null,
	{
		label,
		minStudents,
		passes
	}: {
		label: string;
		minStudents: number;
		/** The plans each student has passed, by student: their request's kept passes. */
		passes: Readonly<Record<string, readonly string[]>>;
	}
): Report {
	const ordered = byStart(lessons);

	// Each student's grades on each task of each plan, and each task's latest wording.
	const entries = new Map<string, Entry>();
	const wording = new Map<string, { number: string; name: string }>();
	const plans = new Map<string, string>();
	for (const lesson of ordered) {
		plans.set(lesson.planId, `${lesson.planCode} ${lesson.planTitle}`);
		for (const line of lesson.lines) {
			if (line.mark === null) continue;
			wording.set(`${lesson.planId}|${line.taskId}`, { number: line.number, name: line.name });
			if (!isGrade(line.mark)) continue;
			const key = `${lesson.student}|${lesson.planId}|${line.taskId}`;
			const entry = entries.get(key) ?? {
				student: lesson.student,
				planId: lesson.planId,
				taskId: line.taskId,
				first: line.mark.number,
				latest: line.mark.number,
				belowAtFirst: isBelowMinimum(line.mark, lesson.minimumPosition),
				reasons: []
			};
			entry.latest = line.mark.number;
			if (line.reason && isBelowMinimum(line.mark, lesson.minimumPosition)) {
				entry.reasons.push(line.reason);
			}
			entries.set(key, entry);
		}
	}
	const all = [...entries.values()];

	// The plans in the edition's order, by module; plans it no longer has after them.
	const known = new Set(outline?.modules.flatMap((m) => m.plans.map((p) => p.id)) ?? []);
	const modules = [
		...(outline?.modules ?? []).map((m) => ({
			title: m.title as string | null,
			plans: m.plans.filter((p) => !p.isExam)
		})),
		{
			title: null,
			plans: [...plans.keys()]
				.filter((id) => !known.has(id))
				.map((id) => ({ id, code: '', time: null as number | null, isExam: false }))
		}
	];

	const planRow = (planId: string, depth: number): AverageRow | null => {
		const on = all.filter((e) => e.planId === planId);
		if (!on.length) return null;
		const groups = new Map<string, Entry[]>();
		for (const e of on) {
			const area = wording.get(`${planId}|${e.taskId}`)!.number.split('.')[0];
			groups.set(area, [...(groups.get(area) ?? []), e]);
		}
		return {
			key: planId,
			label: plans.get(planId)!,
			depth,
			summary: summarise(on),
			children: [...groups].map(([area, list]) => {
				const tasks = new Map<string, Entry[]>();
				for (const e of list) tasks.set(e.taskId, [...(tasks.get(e.taskId) ?? []), e]);
				return {
					key: `${planId}/${area}`,
					label: outline?.areas[area] ? `${area} ${outline.areas[area]}` : area,
					depth: depth + 1,
					summary: summarise(list),
					children: [...tasks].map(([taskId, taskEntries]) => {
						const { number, name } = wording.get(`${planId}|${taskId}`)!;
						return {
							key: `${planId}/${area}/${taskId}`,
							label: `${number} ${name}`,
							depth: depth + 2,
							summary: summarise(taskEntries),
							children: []
						};
					})
				};
			})
		};
	};

	const moduleRows: AverageRow[] = modules.flatMap((m, place) => {
		const rows = m.plans
			.map((p) => planRow(p.id, m.title === null ? 1 : 2))
			.filter((r): r is AverageRow => r !== null);
		if (!rows.length) return [];
		if (m.title === null) return rows;
		const ids = new Set(m.plans.map((p) => p.id));
		return [
			{
				key: `module-${place}`,
				label: m.title,
				depth: 1,
				summary: summarise(all.filter((e) => ids.has(e.planId))),
				children: rows
			}
		];
	});

	const planIds = modules.flatMap((m) => m.plans.map((p) => p.id));
	const reasons: ReasonRow[] = [
		{ label, ...countReasons(reasonsOf(lessons)) },
		...planIds
			.filter((id) => all.some((e) => e.planId === id))
			.map((id) => ({
				label: plans.get(id)!,
				...countReasons(reasonsOf(lessons.filter((l) => l.planId === id)))
			}))
	];

	const byTask = new Map<string, Entry[]>();
	for (const e of all) {
		const key = `${e.planId}|${e.taskId}`;
		byTask.set(key, [...(byTask.get(key) ?? []), e]);
	}
	const mostOftenBelow = [...byTask]
		.map(([key, list]) => {
			const { number, name } = wording.get(key)!;
			const code = plans.get(list[0].planId)!.split(' ')[0];
			return {
				task: `${code} ${number} ${name}`,
				below: list.filter((e) => e.belowAtFirst).length,
				students: list.length,
				reason: usualReason(list.flatMap((e) => e.reasons))
			};
		})
		.filter((r) => r.students >= minStudents && r.below > 0)
		.sort((a, b) => b.below / b.students - a.below / a.students || b.below - a.below)
		.slice(0, 5);

	// Times. Each student's lessons, and the plans they passed.
	const students = new Map<string, ReportLesson[]>();
	for (const lesson of ordered) {
		students.set(lesson.student, [...(students.get(lesson.student) ?? []), lesson]);
	}
	const passed = new Map(
		[...students.keys()].map((student) => [student, new Set(passes[student] ?? [])])
	);
	const timesOver = (
		rowLabel: string,
		depth: number,
		list: { id: string; time: number | null }[],
		whole: boolean
	): TimeRow => {
		const ids = list.map((p) => p.id);
		const firsts: number[] = [];
		const totals: number[] = [];
		for (const [student, own] of students) {
			const per = ids.map((id) => own.filter((l) => l.planId === id));
			if (whole ? !ids.every((id) => passed.get(student)!.has(id)) : !per[0].length) continue;
			firsts.push(per.reduce((sum, on) => sum + (on[0]?.durationMinutes ?? 0), 0));
			totals.push(per.reduce((sum, on) => sum + on.reduce((s, l) => s + l.durationMinutes, 0), 0));
		}
		return {
			label: rowLabel,
			depth,
			planned:
				outline && list.length && list.every((p) => p.time !== null)
					? list.reduce((sum, p) => sum + p.time!, 0)
					: null,
			first: mean(firsts),
			total: mean(totals),
			students: firsts.length
		};
	};
	const timed = (p: { id: string }) => all.some((e) => e.planId === p.id) || plans.has(p.id);
	// The whole course is the edition's plans as it is now: one taken out no longer
	// counts, in who passed or in the minutes. Without the outline, every plan taught.
	const everyPlan = modules.flatMap((m) => m.plans).filter((p) => !outline || known.has(p.id));
	const times: TimeRow[] = [
		timesOver(label, 0, everyPlan, true),
		...modules.flatMap((m) => {
			// A module with nothing but an exam has no plan to pass or time.
			if (!m.plans.length) return [];
			const own = m.plans
				.filter(timed)
				.map((p) => timesOver(plans.get(p.id)!, m.title === null ? 1 : 2, [p], false));
			if (m.title === null) return own;
			return [timesOver(m.title, 1, m.plans, true), ...own];
		})
	];

	return {
		averages: {
			key: 'course',
			label,
			depth: 0,
			summary: summarise(all),
			children: moduleRows
		},
		reasons,
		mostOftenBelow,
		times,
		lessons: lessons.length,
		students: students.size
	};
}
