/**
 * Finishing a lesson (`/teach/lesson/[id]/finish`): what is left to fix
 * before it can be filed, what its fields refuse, the positions offered, and
 * what its gradesheet copies. Plain functions, for the page and the File
 * action alike. Its result and the next lesson plan are `$lib/passing`'s.
 */
import type { AfterTraining } from '$lib/course-completion';
import { POSITION_PATTERN } from '$lib/ctrs';
import type { GradesheetOutlineItem, StoredLine } from '$lib/db/schema/gradesheets';
import {
	gradedTasks,
	isBelowMinimum,
	outstandingItems,
	type Earlier,
	type Grades
} from '$lib/grading';
import { hm } from '$lib/lesson-draft';
import { RESULT_LABELS, RESULT_WORDS } from '$lib/lesson-result';
import {
	earlierOn,
	linesOf,
	mayBeNext,
	metEarlierBy,
	nextPreset,
	plansOutstanding,
	rejudged,
	type FiledLesson,
	type LessonResult
} from '$lib/passing';

export const NEEDS_A_GRADE = 'needs a grade, or not observed';
export const NO_EMOJI = "VATUSA can't keep emoji: take it out.";
export const PICK_A_POSITION = 'Pick the position the lesson was worked on.';
export const START_IN_FUTURE = "The start can't be in the future.";
export const START_UNREADABLE = 'Enter when the lesson started.';
export const DURATION_FORMAT = 'Write it as hours and minutes, such as 1:30.';
export const DURATION_RANGE = 'A lesson lasts more than 0 minutes and under 24 hours.';
export const NEXT_UNKNOWN = 'Choose a lesson.';
/** What leads the lessons a start typed in earlier changes (`FinishCheck.changes`). */
export const EARLIER_START_CHANGES =
	'Filing this with a start before a lesson already filed changes:';
/** The question File asks before it changes them, and its confirm button. */
export const EARLIER_START_QUESTION = 'File with an earlier start?';
export const EARLIER_START_CONFIRM = 'File';

/**
 * A lesson already filed whose result filing this one changes: one on the
 * same lesson plan that started after the Start typed in.
 */
export type StartChange = {
	/** Its gradesheet's id. */
	id: string;
	planCode: string;
	startedAt: Date;
	/** The result its gradesheet stores now. */
	from: LessonResult;
	/** The result filing this lesson gives it. */
	to: LessonResult;
};

/** How a change is said after the lesson's plan code and date: "Not passed becomes already passed". */
export function becomes(change: Pick<StartChange, 'from' | 'to'>): string {
	return `${RESULT_LABELS[change.from]} becomes ${RESULT_WORDS[change.to]}`;
}

/**
 * The changes a teacher confirmed, as File sends them (`confirmed`) and
 * checks them: empty when there are none, and different whenever what would
 * change is not what the teacher was shown.
 */
export function changesKey(changes: readonly Pick<StartChange, 'id' | 'to'>[]): string {
	return changes
		.map((change) => `${change.id}:${change.to}`)
		.sort()
		.join(',');
}

/**
 * The ends of a course Next offers, as Next's value: the course's place after
 * training (`afterTrainingOptions`). A lesson plan's id is never one of them.
 */
export const ENDING_VALUES: Record<AfterTraining, string> = {
	'rating-exam': 'end:rating-exam',
	'certification-update': 'end:training-complete'
};

/** Each end of a course as Next names it. */
export const ENDING_LABELS: Record<AfterTraining, string> = {
	'rating-exam': 'Recommend for the rating exam',
	'certification-update': 'Training complete'
};

/** The end of a course a Next value names; null for a lesson plan's id, or none. */
export function endingOf(value: string): AfterTraining | null {
	const found = Object.entries(ENDING_VALUES).find(([, v]) => v === value);
	return found ? (found[0] as AfterTraining) : null;
}

/**
 * Next's options in order: each lesson plan that can be next, then each end of
 * the course on offer. The label is the plain text, with nothing marking the
 * preset: that is the one selected when Finish opens.
 */
export function nextOptions(
	plans: readonly { id: string; code: string; title: string; isExam: boolean }[],
	endings: readonly AfterTraining[]
): { value: string; label: string }[] {
	return [
		...plans
			.filter((plan) => !plan.isExam)
			.map((plan) => ({ value: plan.id, label: `${plan.code} ${plan.title}` })),
		...endings.map((ending) => ({ value: ENDING_VALUES[ending], label: ENDING_LABELS[ending] }))
	];
}

/**
 * What a cover is told once everything is passed: who can end the course,
 * as the course ends (`endings`, its places after training).
 */
export function onlyTheirTeacher(name: string, endings: readonly AfterTraining[]): string {
	const can =
		endings.length > 1
			? 'end their training'
			: endings[0] === 'certification-update'
				? 'mark their training complete'
				: 'recommend them for the rating exam';
	return `Every lesson plan is passed. Only ${name} can ${can}.`;
}

/** A plan task as Finish reads it. */
export type FinishTask = {
	id: string;
	number: string;
	name: string;
	required: boolean;
	statements: { knowledge: string; skill: string };
};

/** Finish's fields as the form sends them. */
export type FinishFields = {
	/** A lesson plan's id, or empty for none. */
	next: string;
	/** An instant in UTC, as an ISO string. */
	start: string;
	/** Hours and minutes, such as `1:30`. */
	duration: string;
	/** Facility and type, such as `IND_GND`. */
	position: string;
	generalComments: string;
};

/** One thing to fix before filing: on a task of the lesson, or in a field of Finish. */
export type ToFix = {
	taskId?: string;
	field?: 'duration' | 'position' | 'generalComments';
	label: string;
	message: string;
};

export type FinishProblems = Partial<Record<'start' | 'duration' | 'next', string>>;

/** A duration written as hours and minutes, in minutes; null when it isn't written so. */
export function parseDuration(text: string): number | null {
	const match = /^(\d{1,3}):([0-5]\d)$/.exec(text.trim());
	return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Any character outside the basic plane, which is where emoji are. */
const hasEmoji = (text: string) => /[\u{10000}-\u{10FFFF}]/u.test(text);

const POSITION_TYPES = ['DEL', 'GND', 'TWR', 'APP', 'DEP', 'CTR', 'FSS'] as const;

/**
 * The positions Finish offers (courseware 0052): the facility and type of
 * each of the catalogue's positions in use whose callsign VATUSA would take,
 * the middle part dropped (`IND_1_GND` is `IND_GND`), each once in the
 * catalogue's order; then `ZID_` with each type.
 */
export function positionChoices(
	positions: readonly { callsign: string; retired: boolean }[]
): string[] {
	const choices = new Set<string>();
	for (const { callsign, retired } of positions) {
		const match = retired ? null : POSITION_PATTERN.exec(callsign);
		if (match) choices.add(`${match[1]}_${match[4]}`);
	}
	const zid = POSITION_TYPES.map((type) => `ZID_${type}`);
	return [...[...choices].filter((choice) => !zid.includes(choice)), ...zid];
}

/**
 * The position a callsign stands for, its middle part dropped (`IND_831_CTR`
 * is `IND_CTR`), when Finish offers it; null for one it doesn't (another
 * ARTCC's, an observer's, a pilot's), which presets nothing.
 */
export function positionOf(callsign: string, positions: readonly string[]): string | null {
	const match = POSITION_PATTERN.exec(callsign);
	const position = match ? `${match[1]}_${match[4]}` : null;
	return position !== null && positions.includes(position) ? position : null;
}

/**
 * A classroom lesson's position: `ZID_` and the type the plan's scenarios'
 * student positions all share (`ZID_GND`). Null with no scenarios, with more
 * than one type among them, or with a callsign that isn't known or has no type.
 */
export function classroomPosition(
	callsigns: readonly (string | null)[],
	positions: readonly string[]
): string | null {
	const types = new Set(callsigns.map((c) => (c ? POSITION_PATTERN.exec(c)?.[4] : null) ?? null));
	const [type] = types;
	if (types.size !== 1 || type === null) return null;
	return positionOf(`ZID_${type}`, positions);
}

const HOUR_MS = 60 * 60_000;

/** Whether a session that ended at `ended` did so within an hour of the lesson, start to end. */
export function endedAroundLesson(ended: Date, start: Date, end: Date): boolean {
	const at = ended.getTime();
	return at >= start.getTime() - HOUR_MS && at <= end.getTime() + HOUR_MS;
}

/** The outline's titles, as a gradesheet copies them. */
export function outlineTitles(
	outline: readonly { title: string; items: readonly unknown[] }[]
): GradesheetOutlineItem[] {
	return outline.map((item) => ({
		title: item.title,
		items: outlineTitles(item.items as { title: string; items: unknown[] }[])
	}));
}

/**
 * The lines a gradesheet saves: each graded task with a mark; a blank
 * optional task as not observed, or on a repeat left out when already met.
 * On a repeat, a blank required task already met is kept as a hidden line
 * naming the gradesheet that met it (`metBy`, from `metEarlierBy()`), so the
 * lesson is judged again if that one is corrected or voided. A blank required
 * task that isn't met is something to fix, and no line.
 */
export function gradesheetLines(
	tasks: readonly FinishTask[],
	grades: Grades,
	earlier: Earlier,
	minimumPosition: number | null,
	metBy: Readonly<Record<string, string>>
): StoredLine[] {
	return gradedTasks(tasks).flatMap((task): StoredLine[] => {
		const given = grades.marks[task.id];
		if (given === undefined && earlier.metBefore.includes(task.id)) {
			const by = metBy[task.id];
			if (!task.required || by === undefined) return [];
			return [
				{
					taskId: task.id,
					number: task.number,
					name: task.name,
					required: true,
					mark: null,
					metBy: by
				}
			];
		}
		if (given === undefined && task.required) return [];
		const mark = given ?? 'not-observed';
		return [
			{
				taskId: task.id,
				number: task.number,
				name: task.name,
				required: task.required,
				mark,
				reason: isBelowMinimum(mark, minimumPosition) ? (grades.reasons[task.id] ?? null) : null,
				comment: grades.comments[task.id] ?? ''
			}
		];
	});
}

export type FinishInput = {
	draftId: string;
	/** When Start was pressed: what the lesson is measured from when the Start field can't be read. */
	draftStartedAt: Date;
	/** The plan taught, as it is now. */
	plan: { id: string; time: number | null; tasks: readonly FinishTask[] };
	minimumPosition: number | null;
	grades: Grades;
	/** The lessons already filed for the request. */
	filed: readonly FiledLesson[];
	/**
	 * What each of those lessons' gradesheets reads now, by its id: the plan's
	 * code and the stored result, for saying what a start typed in earlier
	 * changes. A lesson not here is never listed.
	 */
	stored?: readonly { id: string; planCode: string; result: LessonResult }[];
	/** The request's passes (`lessonPasses`): each plan passed, with the gradesheet that earned it. */
	passes: Readonly<Record<string, string>>;
	/** The edition's lesson plans, in the course's order. */
	plans: readonly { id: string; isExam: boolean }[];
	/** The plans passed or credited before this lesson. */
	settled: Iterable<string>;
	/** The positions offered (`positionChoices`). */
	positions: readonly string[];
	/**
	 * How the teacher finishing may end the course (`afterTrainingOptions`):
	 * the assigned teacher's, while the request is In Training; none for a
	 * cover. Offered only once this lesson leaves nothing to pass.
	 */
	endings?: readonly AfterTraining[];
	fields: FinishFields;
	now: Date;
};

export type FinishCheck = {
	/** Whether it can be filed: nothing to fix and no field refused. */
	ok: boolean;
	toFix: ToFix[];
	problems: FinishProblems;
	/** Said, without stopping the filing. */
	warning: string | null;
	/** This lesson's result among the request's lessons, judged again with it (`rejudged()`). */
	result: LessonResult;
	/**
	 * The lessons already filed that filing this one changes, earliest first:
	 * those that started after the Start typed in and whose stored result is no
	 * longer theirs. File asks before it changes any (`changesKey()`).
	 */
	changes: StartChange[];
	/** Whether the plan taught is passed or credited once this lesson is filed, by any lesson. */
	planPassed: boolean;
	/** How many outstanding items the lesson leaves on its plan. */
	outstanding: number;
	/**
	 * What Next offers first: a lesson plan's id, or an end of the course
	 * (`ENDING_VALUES`) when this lesson passed the last plan to pass and
	 * the course ends one way; null when there is none to offer.
	 */
	preset: string | null;
	/**
	 * Whether, with this lesson filed, every lesson plan that isn't an exam is
	 * passed or credited: by this lesson, or by one already filed that passes
	 * once this one is.
	 */
	allPassed: boolean;
	/** The ends of the course Next offers (`input.endings`, once `allPassed`). */
	endings: AfterTraining[];
	/** The end of the course chosen as Next, if one offered was. */
	ending: AfterTraining | null;
	/** The Start field as an instant; null when it can't be read. */
	startedAt: Date | null;
	durationMinutes: number | null;
	/** What earlier lessons say to this one, by its start. */
	earlier: Earlier;
	/** The earlier lesson that met each task `earlier` calls met before, by task id. */
	metBy: Record<string, string>;
	/** The lesson as `$lib/passing` reads it. */
	lesson: FiledLesson;
};

/**
 * Finish, checked: everything to fix, each field's refusal, the warning, and
 * the lesson's result and next as they stand. Earlier lessons are those that
 * started before the Start field.
 *
 * The result, whether everything is passed, the endings and the plan offered
 * first all come from the request's lessons judged again with this one among
 * them (`rejudged()`, as File stores them): a start typed in before a lesson
 * already filed can pass that lesson, and so the plan, though this one falls
 * short.
 */
export function checkFinish(input: FinishInput): FinishCheck {
	const { plan, grades, fields, minimumPosition } = input;
	const problems: FinishProblems = {};

	const typed = new Date(fields.start);
	const startedAt = fields.start !== '' && !Number.isNaN(typed.getTime()) ? typed : null;
	if (!startedAt) problems.start = START_UNREADABLE;
	else if (startedAt.getTime() > input.now.getTime()) problems.start = START_IN_FUTURE;
	const start = startedAt ?? input.draftStartedAt;

	const durationMinutes = parseDuration(fields.duration);
	if (durationMinutes === null) problems.duration = DURATION_FORMAT;
	else if (durationMinutes <= 0 || durationMinutes >= 24 * 60) problems.duration = DURATION_RANGE;
	const warning =
		durationMinutes !== null &&
		!problems.duration &&
		plan.time !== null &&
		durationMinutes < plan.time / 2
			? `That's under half of this plan's ${hm(plan.time)}. File it if that's right.`
			: null;

	const earlier = earlierOn(plan, minimumPosition, input.filed, start);
	const toFix: ToFix[] = [];
	for (const task of gradedTasks(plan.tasks)) {
		const label = `${task.number} ${task.name}`;
		const mark = grades.marks[task.id];
		const comment = grades.comments[task.id] ?? '';
		if (mark === undefined) {
			if (task.required && !earlier.metBefore.includes(task.id)) {
				toFix.push({ taskId: task.id, label, message: NEEDS_A_GRADE });
			}
			// Already met, it gets no grade on the gradesheet, and its comment is left out.
			if (task.required || earlier.metBefore.includes(task.id)) continue;
		}
		if (isBelowMinimum(mark, minimumPosition)) {
			const needs = [
				grades.reasons[task.id] ? null : 'a reason',
				comment.trim() === '' ? 'a comment' : null
			].filter(Boolean);
			if (needs.length > 0) {
				toFix.push({
					taskId: task.id,
					label,
					message: `is below the minimum, so it needs ${needs.join(' and ')}`
				});
			}
		}
		if (hasEmoji(comment)) toFix.push({ taskId: task.id, label, message: NO_EMOJI });
	}
	if (hasEmoji(fields.generalComments)) {
		toFix.push({ field: 'generalComments', label: 'General comments', message: NO_EMOJI });
	}
	// An empty Duration is said here as well as by its own line; a wrong one only by its line.
	if (fields.duration.trim() === '') {
		toFix.push({ field: 'duration', label: 'Duration', message: DURATION_FORMAT });
	}
	if (!input.positions.includes(fields.position)) {
		toFix.push({ field: 'position', label: 'Position', message: PICK_A_POSITION });
	}

	const lesson: FiledLesson = {
		id: input.draftId,
		planId: plan.id,
		startedAt: start,
		minimumPosition,
		lines: linesOf(plan.tasks, grades)
	};
	const judged = rejudged(input.filed, { filed: lesson }, input.passes);
	const result = judged.results[lesson.id];
	const storedBy = new Map((input.stored ?? []).map((sheet) => [sheet.id, sheet]));
	const changes = input.filed
		.filter((other) => other.id !== lesson.id && other.startedAt.getTime() > start.getTime())
		.flatMap((other): StartChange[] => {
			const sheet = storedBy.get(other.id);
			const to = judged.results[other.id];
			if (!sheet || sheet.result === to) return [];
			const { id, startedAt } = other;
			return [{ id, planCode: sheet.planCode, startedAt, from: sheet.result, to }];
		})
		.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());

	// The plans passed once this is filed: by this lesson, or by another that now passes.
	const settled = [...input.settled, ...judged.gained];
	const planPassed = settled.includes(plan.id);
	const allPassed = plansOutstanding(input.plans, settled).length === 0;
	const endings = allPassed ? [...(input.endings ?? [])] : [];
	const chosen = endingOf(fields.next);
	const ending = chosen !== null && endings.includes(chosen) ? chosen : null;
	// The course moves on when this lesson passes, or its filing passes the plan by another.
	const moved = result === 'passed' || judged.gained.includes(plan.id);
	// Preset once this filing made everything passed, where the course ends one way.
	const preset =
		moved && endings.length === 1
			? ENDING_VALUES[endings[0]]
			: (nextPreset(input.plans, plan.id, moved ? 'passed' : result, settled)?.id ?? null);
	// With nothing to offer first, none may be chosen.
	const noNext = fields.next === '' && preset === null;
	if (!noNext && ending === null && !mayBeNext(input.plans, fields.next)) {
		problems.next = NEXT_UNKNOWN;
	}

	return {
		ok: toFix.length === 0 && Object.keys(problems).length === 0,
		toFix,
		problems,
		warning,
		result,
		changes,
		planPassed,
		outstanding: outstandingItems(plan.tasks, grades, earlier, minimumPosition).length,
		preset,
		allPassed,
		endings,
		ending,
		startedAt,
		durationMinutes,
		earlier,
		metBy: metEarlierBy(plan.id, minimumPosition, input.filed, start),
		lesson
	};
}
