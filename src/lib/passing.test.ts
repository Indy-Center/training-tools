import { describe, expect, it } from 'vitest';
import {
	countingPasses,
	creditedBefore,
	earlierOn,
	latestGrades,
	lessonResult,
	linesOf,
	madeIncomplete,
	mayBeNext,
	metEarlierBy,
	nextPreset,
	outstandingOn,
	passChange,
	planStandings,
	plansOutstanding,
	settledPlans,
	passedOf,
	rejudged,
	standing,
	stillToPass,
	type FiledLesson,
	type FiledLine,
	type LessonResult
} from './passing';
import { FIRST_LESSON, NO_GRADES, type GradeMark, type Grades } from './grading';
import { fakeGradePoint } from '$lib/testing/cms';
import type { LessonPlanTask } from '$lib/server/cms/courseware-schema';

/** A made-up plan task: graded (it has statements) and required unless told otherwise. */
function task(id: string, overrides: Partial<LessonPlanTask> = {}): LessonPlanTask {
	return {
		id,
		task: { id: `cat-${id}`, number: `1.${id}`, name: `Made-up task ${id}` },
		required: true,
		statements: { knowledge: 'Knows it.', skill: 'Does it.' },
		teacherNotes: '',
		...overrides
	};
}

// The four-point scale, its third point the minimum.
const point = (position: number): GradeMark => {
	const { label, number } = fakeGradePoint(position);
	return { position, number, label };
};
const MIN = 3;
const NO = 'not-observed' as const;

const PLAN = 'plan-made-up-1';
const day = (n: number) => new Date(Date.UTC(2031, 0, n, 18));

/** A line of a gradesheet: a required task unless told otherwise; a number is that point of the scale. */
const line = (taskId: string, mark: number | typeof NO | null, required = true): FiledLine => ({
	taskId,
	required,
	mark: typeof mark === 'number' ? point(mark) : mark
});

/** A filed lesson on the made-up plan, at the minimum of 3, started on a day of the month. */
function lesson(
	id: string,
	startedOn: number,
	lines: FiledLine[],
	overrides: Partial<FiledLesson> = {}
): FiledLesson {
	return { id, planId: PLAN, startedAt: day(startedOn), minimumPosition: MIN, lines, ...overrides };
}

describe('a lesson’s result', () => {
	it('passes a first lesson when every required task reached the minimum', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 4)]);
		expect(lessonResult(first, [])).toBe('passed');
	});

	it('does not pass with a required task below the minimum', () => {
		const first = lesson('l1', 1, [line('a', 2), line('b', 4)]);
		expect(lessonResult(first, [])).toBe('not-passed');
	});

	it('takes nothing from an optional task that was not observed', () => {
		const first = lesson('l1', 1, [line('a', 3), line('c', NO, false), line('d', null, false)]);
		expect(lessonResult(first, [])).toBe('passed');
	});

	it('takes nothing from an optional task at or above the minimum', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 3, false), line('c', 4, false)]);
		expect(lessonResult(first, [])).toBe('passed');
	});

	it('does not pass with an optional task below the minimum', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 2, false)]);
		expect(lessonResult(first, [])).toBe('not-passed');
	});

	it('is incomplete on a required task not observed, or blank, with no earlier lesson', () => {
		expect(lessonResult(lesson('l1', 1, [line('a', 4), line('b', NO)]), [])).toBe('incomplete');
		expect(lessonResult(lesson('l1', 1, [line('a', 4), line('b', null)]), [])).toBe('incomplete');
	});

	it('is not passed, not incomplete, with a grade below the minimum beside a required task not observed', () => {
		const optionalBelow = lesson('l1', 1, [line('a', NO), line('b', 2, false)]);
		const requiredBelow = lesson('l1', 1, [line('a', NO), line('b', 2)]);
		expect(lessonResult(optionalBelow, [])).toBe('not-passed');
		expect(lessonResult(requiredBelow, [])).toBe('not-passed');
	});

	it('is incomplete on a repeat once the earlier lesson that met the task is left out, as a voided one is', () => {
		const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
		const repeat = lesson('l2', 2, [line('a', null), line('b', 3)]);
		expect(standing([first, repeat]).results.l2).toBe('passed');
		expect(standing([repeat])).toEqual({
			results: { l2: 'incomplete' },
			passedBy: {},
			unmet: { l2: ['a'] }
		});
	});

	it('is incomplete on a repeat once the earlier lesson is corrected to below the minimum', () => {
		const corrected = lesson('l1', 1, [line('a', 2), line('b', 2)]);
		const repeat = lesson('l2', 2, [line('a', null), line('b', 3)]);
		expect(standing([corrected, repeat]).results).toEqual({ l1: 'not-passed', l2: 'incomplete' });
	});

	it('passes a repeat where a task with no grade now was met in an earlier lesson', () => {
		const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
		const blank = lesson('l2', 2, [line('a', null), line('b', 3)]);
		const notObserved = lesson('l2', 2, [line('a', NO), line('b', 3)]);
		expect(lessonResult(blank, [first])).toBe('passed');
		expect(lessonResult(notObserved, [first])).toBe('passed');
	});

	it('goes by the grade given now, not an earlier one that met the minimum', () => {
		const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
		const second = lesson('l2', 2, [line('a', 2), line('b', 3)]);
		expect(lessonResult(second, [first])).toBe('not-passed');
	});

	it('goes by the latest earlier grade where there is none now', () => {
		const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
		const second = lesson('l2', 2, [line('a', 2), line('b', 2)]);
		const third = lesson('l3', 3, [line('a', null), line('b', 3)]);
		// The latest grade on "a" is below the minimum, so no earlier lesson meets it.
		expect(lessonResult(third, [first, second])).toBe('incomplete');
	});

	it('skips not observed when it looks for the latest earlier grade', () => {
		const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
		const second = lesson('l2', 2, [line('a', NO), line('b', 2)]);
		const third = lesson('l3', 3, [line('a', null), line('b', 3)]);
		expect(lessonResult(third, [first, second])).toBe('passed');
	});

	it('is neutral for a repeat that falls short of a plan already passed, below the minimum or incomplete', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 3)]);
		const worse = lesson('l2', 2, [line('a', 1), line('b', 3)]);
		expect(lessonResult(worse, [first])).toBe('neutral');
		const second = lesson('l2', 2, [line('a', 2), line('b', 3)]);
		// "a" was last graded below the minimum, so the third lesson leaves it unmet.
		const third = lesson('l3', 3, [line('a', NO), line('b', 3)]);
		expect(standing([first, second, third]).results.l3).toBe('neutral');
	});

	it('passes again on a repeat of a passed plan that meets the minimum', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 3)]);
		const again = lesson('l2', 2, [line('a', 4), line('b', null)]);
		expect(lessonResult(again, [first])).toBe('passed');
	});

	it('measures against the minimum the lesson itself was filed with', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 3)]);
		const raised = lesson('l2', 2, [line('a', null), line('b', 4)], { minimumPosition: 4 });
		// The plan was passed at 3; at 4 the earlier 3 on "a" no longer meets it.
		expect(lessonResult(first, [])).toBe('passed');
		expect(lessonResult(raised, [first])).toBe('neutral');
		expect(lessonResult(lesson('l1', 1, [line('a', 1)], { minimumPosition: null }), [])).toBe(
			'passed'
		);
	});

	it('reads only lessons on the same plan', () => {
		const other = lesson('l1', 1, [line('a', 4)], { planId: 'plan-made-up-2' });
		const here = lesson('l2', 2, [line('a', null), line('b', 3)]);
		expect(lessonResult(here, [other])).toBe('incomplete');
	});

	it('judges a correction in place of what was filed before', () => {
		const first = lesson('l1', 1, [line('a', 2), line('b', 3)]);
		const corrected = lesson('l1', 1, [line('a', 3), line('b', 3)]);
		expect(lessonResult(corrected, [first])).toBe('passed');
	});
});

describe('a start typed in earlier than a lesson already filed', () => {
	// Filed first, started later.
	const later = lesson('l-later', 5, [line('a', 4), line('b', NO)]);

	it('orders lessons by their start, not by when they were filed', () => {
		const earlier = lesson('l-earlier', 2, [line('a', 1), line('b', 3)]);
		// The earlier lesson can't lean on a lesson that started after it.
		expect(lessonResult(earlier, [later])).toBe('not-passed');
	});

	it('can make the later lesson the one that passes the plan', () => {
		const earlier = lesson('l-earlier', 2, [line('a', 1), line('b', 3)]);
		expect(standing([later]).results).toEqual({ 'l-later': 'incomplete' });
		const now = standing([later, earlier]);
		expect(now.results).toEqual({ 'l-earlier': 'not-passed', 'l-later': 'passed' });
		expect(now.passedBy).toEqual({ [PLAN]: 'l-later' });
	});

	it('keeps the order given for two lessons with the same start', () => {
		const one = lesson('l1', 1, [line('a', 3)]);
		const two = lesson('l2', 1, [line('a', 1)]);
		expect(standing([one, two]).results).toEqual({ l1: 'passed', l2: 'neutral' });
		expect(standing([two, one]).results).toEqual({ l2: 'not-passed', l1: 'passed' });
	});
});

describe('where a student stands', () => {
	it('records a pass by the lesson that first earned it, and keeps it after a worse repeat', () => {
		const lessons = [
			lesson('l1', 1, [line('a', 2)]),
			lesson('l2', 2, [line('a', 3)]),
			lesson('l3', 3, [line('a', 1)]),
			lesson('l4', 4, [line('a', 4)])
		];
		const now = standing(lessons);
		expect(now.results).toEqual({ l1: 'not-passed', l2: 'passed', l3: 'neutral', l4: 'passed' });
		expect(now.passedBy).toEqual({ [PLAN]: 'l2' });
	});

	it('loses a pass when the lesson that earned it is left out, as a voided one is', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 2)]);
		const second = lesson('l2', 2, [line('a', null), line('b', 3)]);
		expect(standing([first, second]).passedBy).toEqual({ [PLAN]: 'l2' });
		// Without the first, "a" was never met.
		expect(standing([second])).toEqual({
			results: { l2: 'incomplete' },
			passedBy: {},
			unmet: { l2: ['a'] }
		});
	});

	it('names the lesson that met each task before, by the task’s latest grade', () => {
		const lessons = [
			lesson('l1', 1, [line('a', 4), line('b', 3), line('c', 3)]),
			lesson('l2', 2, [line('a', NO), line('b', 2), line('c', 4)]),
			lesson('l3', 3, [line('a', 1)], { planId: 'plan-made-up-2' })
		];
		// "a" was not observed again, "b" fell below the minimum, "c" was met again.
		expect(metEarlierBy(PLAN, MIN, lessons)).toEqual({ a: 'l1', c: 'l2' });
		expect(metEarlierBy(PLAN, MIN, lessons, day(2))).toEqual({ a: 'l1', b: 'l1', c: 'l1' });
		expect(metEarlierBy(PLAN, MIN, lessons, day(1))).toEqual({});
	});

	it('loses no pass by correcting one of two passing lessons, and loses it with the only one', () => {
		const first = lesson('l1', 1, [line('a', 3)]);
		const second = lesson('l2', 2, [line('a', 4)]);
		const worse = { ...first, lines: [line('a', 1)] };
		const passes = { [PLAN]: 'l1' };
		expect(passChange([first, second], worse, passes)).toBeNull();
		expect(passChange([first], worse, passes)).toBe('lost');
		const worseSecond = { ...second, lines: [line('a', 1)] };
		expect(passChange([first, second], worseSecond, passes)).toBeNull();
		expect(passChange([worse], first, {})).toBe('gained');
	});

	it('goes by the request’s passes: a kept pass the rule alone wouldn’t give is lost with the lesson that earned it', () => {
		// The repeat earned the pass on "a" met by the first; a backdated lesson between undid that.
		const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
		const between = lesson('l2', 2, [line('a', 1), line('b', 3)]);
		const repeat = lesson('l3', 3, [line('a', null), line('b', 3)]);
		const filed = [first, between, repeat];
		const passes = { [PLAN]: 'l3' };
		const worse = { ...repeat, lines: [line('a', null), line('b', 1)] };
		// By the rule alone the plan was never passed, so nothing seemed lost.
		expect(passChange(filed, worse, standing(filed).passedBy)).toBeNull();
		expect(passChange(filed, worse, passes)).toBe('lost');
	});

	it('keeps each plan apart', () => {
		const now = standing([
			lesson('l1', 1, [line('a', 3)]),
			lesson('l2', 2, [line('x', 1)], { planId: 'plan-made-up-2' })
		]);
		expect(now.results).toEqual({ l1: 'passed', l2: 'not-passed' });
		expect(now.passedBy).toEqual({ [PLAN]: 'l1' });
	});
});

describe('a request judged again after a correction or a void', () => {
	const other = (id: string, startedOn: number, mark: number) =>
		lesson(id, startedOn, [line('x', mark)], { planId: 'plan-made-up-2' });

	it('turns not passed into passed when the only grade below the minimum is raised', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 2, false)]);
		expect(standing([first]).results.l1).toBe('not-passed');
		const corrected = lesson('l1', 1, [line('a', 3), line('b', 3, false)]);
		expect(rejudged([first], { corrected }, {})).toEqual({
			results: { l1: 'passed' },
			passes: { [PLAN]: 'l1' },
			lost: [],
			gained: [PLAN]
		});
	});

	it('turns passed into not passed or incomplete, losing a pass only that lesson earned', () => {
		const filed = [lesson('l1', 1, [line('a', 3), line('b', 3)]), other('l2', 2, 3)];
		const passes = { [PLAN]: 'l1', 'plan-made-up-2': 'l2' };
		const below = lesson('l1', 1, [line('a', 3), line('b', 1)]);
		expect(rejudged(filed, { corrected: below }, passes)).toEqual({
			results: { l1: 'not-passed', l2: 'passed' },
			passes: { 'plan-made-up-2': 'l2' },
			lost: [PLAN],
			gained: []
		});
		const notObserved = lesson('l1', 1, [line('a', 3), line('b', NO)]);
		expect(rejudged(filed, { corrected: notObserved }, passes)).toMatchObject({
			results: { l1: 'incomplete', l2: 'passed' },
			lost: [PLAN]
		});
	});

	it('moves between not passed and incomplete', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 1)]);
		const corrected = lesson('l1', 1, [line('a', 3), line('b', NO)]);
		expect(rejudged([first], { corrected }, {}).results).toEqual({ l1: 'incomplete' });
		expect(rejudged([corrected], { corrected: first }, {}).results).toEqual({ l1: 'not-passed' });
	});

	it('gains a pass, and leaves a later repeat that falls short neutral', () => {
		const filed = [lesson('l1', 1, [line('a', 1)]), lesson('l2', 2, [line('a', 2)])];
		expect(rejudged(filed, { corrected: lesson('l1', 1, [line('a', 4)]) }, {})).toEqual({
			results: { l1: 'passed', l2: 'neutral' },
			passes: { [PLAN]: 'l1' },
			lost: [],
			gained: [PLAN]
		});
	});

	it('keeps a repeat of a plan still passed neutral, however it is corrected', () => {
		const first = lesson('l1', 1, [line('a', 3), line('b', 3)]);
		const repeat = lesson('l2', 2, [line('a', 1), line('b', 3)]);
		const passes = { [PLAN]: 'l1' };
		expect(standing([first, repeat]).results.l2).toBe('neutral');
		// "a" was last graded below the minimum, so leaving it out now leaves it unmet.
		const third = lesson('l3', 3, [line('a', 1), line('b', 3)]);
		const corrected = lesson('l3', 3, [line('a', NO), line('b', 3)]);
		expect(rejudged([first, repeat, third], { corrected }, passes)).toEqual({
			results: { l1: 'passed', l2: 'neutral', l3: 'neutral' },
			passes,
			lost: [],
			gained: []
		});
	});

	it('turns a repeat incomplete when the earlier lesson that met its task is voided', () => {
		const first = lesson('l1', 1, [line('a', 4), line('b', 3)]);
		// "a" is the repeat's hidden line: required, no mark, met by the first.
		const repeat = lesson('l2', 2, [line('a', null), line('b', 3)]);
		expect(standing([first, repeat]).results).toEqual({ l1: 'passed', l2: 'passed' });
		expect(rejudged([first, repeat], { voided: 'l1' }, { [PLAN]: 'l1' })).toEqual({
			results: { l2: 'incomplete' },
			passes: {},
			lost: [PLAN],
			gained: []
		});
	});

	it('turns a repeat incomplete when the earlier lesson is corrected to no longer meet its task', () => {
		const first = lesson('l1', 1, [line('a', 4), line('b', 3)]);
		const repeat = lesson('l2', 2, [line('a', null), line('b', 3)]);
		const corrected = lesson('l1', 1, [line('a', 2), line('b', 3)]);
		expect(rejudged([first, repeat], { corrected }, { [PLAN]: 'l1' })).toEqual({
			results: { l1: 'not-passed', l2: 'incomplete' },
			passes: {},
			lost: [PLAN],
			gained: []
		});
	});

	it('gives a voided lesson’s pass to the next lesson that earns it, and drops one nothing else earns', () => {
		const filed = [lesson('l1', 1, [line('a', 3)]), lesson('l2', 2, [line('a', 3)])];
		expect(rejudged(filed, { voided: 'l1' }, { [PLAN]: 'l1' })).toEqual({
			results: { l2: 'passed' },
			passes: { [PLAN]: 'l2' },
			lost: [],
			gained: []
		});
		expect(rejudged([filed[0]], { voided: 'l1' }, { [PLAN]: 'l1' })).toEqual({
			results: {},
			passes: {},
			lost: [PLAN],
			gained: []
		});
	});

	it('turns a repeat that was neutral into a not-passed one when the pass is voided', () => {
		const filed = [lesson('l1', 1, [line('a', 3)]), lesson('l2', 2, [line('a', 1)])];
		expect(rejudged(filed, { voided: 'l1' }, { [PLAN]: 'l1' })).toMatchObject({
			results: { l2: 'not-passed' },
			passes: {},
			lost: [PLAN]
		});
	});

	it('keeps an entry of the passes that no gradesheet of the request earned', () => {
		const first = lesson('l1', 1, [line('a', 3)]);
		const passes = { [PLAN]: 'l1', 'plan-made-up-9': 'credit' };
		const kept = { 'plan-made-up-9': 'credit' };
		expect(rejudged([first], { voided: 'l1' }, passes).passes).toEqual(kept);
		const corrected = lesson('l1', 1, [line('a', 1)]);
		expect(rejudged([first], { corrected }, passes)).toMatchObject({ passes: kept, lost: [PLAN] });
	});
});

describe('a pass stays', () => {
	// The first lesson falls short on "b" and meets "a"; the repeat leaves "a" to it and passes.
	const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
	const repeat = lesson('l3', 3, [line('a', null), line('b', 3)]);
	const passes = { [PLAN]: 'l3' };

	it('gains a pass from a filing, and judges the lessons already filed with it', () => {
		// Filed first, started later: not passed alone, a neutral repeat once the plan is passed before it.
		const later = lesson('l-later', 3, [line('a', 1)]);
		const backdated = lesson('l-earlier', 1, [line('a', 3)]);
		expect(rejudged([later], { filed: backdated }, {})).toEqual({
			results: { 'l-earlier': 'passed', 'l-later': 'neutral' },
			passes: { [PLAN]: 'l-earlier' },
			lost: [],
			gained: [PLAN]
		});
	});

	it('gains a pass for a lesson already filed, when the filing meets the task it lacked', () => {
		const later = lesson('l-later', 3, [line('a', 4), line('b', NO)]);
		expect(standing([later]).results).toEqual({ 'l-later': 'incomplete' });
		const backdated = lesson('l-earlier', 1, [line('a', 1), line('b', 3)]);
		expect(rejudged([later], { filed: backdated }, {})).toEqual({
			results: { 'l-earlier': 'not-passed', 'l-later': 'passed' },
			passes: { [PLAN]: 'l-later' },
			lost: [],
			gained: [PLAN]
		});
	});

	it('is not taken away by a later filing the rules would no longer give it after', () => {
		// Started between the two, it grades "a" below the minimum: the repeat no longer has it met.
		const between = lesson('l2', 2, [line('a', 1), line('b', 3)]);
		expect(rejudged([first, repeat], { filed: between }, passes)).toEqual({
			results: { l1: 'not-passed', l2: 'not-passed', l3: 'incomplete' },
			passes,
			lost: [],
			gained: []
		});
	});

	describe('kept though the rule alone would no longer give it', () => {
		// Started between the two, "a" below the minimum: the repeat no longer has it met.
		const between = lesson('l2', 2, [line('a', 1), line('b', 3)]);
		const filed = [first, between, repeat];
		const stands = { l1: 'not-passed', l2: 'not-passed', l3: 'incomplete' };

		it('makes a later lesson that falls short a neutral repeat, not passed or incomplete', () => {
			const below = lesson('l4', 4, [line('a', 3), line('b', 1)]);
			expect(rejudged(filed, { filed: below }, passes)).toEqual({
				results: { ...stands, l4: 'neutral' },
				passes,
				lost: [],
				gained: []
			});
			const unseen = lesson('l4', 4, [line('a', NO), line('b', 3)]);
			expect(rejudged(filed, { filed: unseen }, passes).results).toEqual({
				...stands,
				l4: 'neutral'
			});
		});

		it('still passes a later lesson that leaves a task to one that met it', () => {
			const meets = lesson('l4', 4, [line('a', 3), line('b', 3)]);
			const stoodOn = lesson('l5', 5, [line('a', null), line('b', 3)]);
			expect(rejudged([...filed, meets], { filed: stoodOn }, passes).results).toEqual({
				...stands,
				l4: 'passed',
				l5: 'passed'
			});
		});

		it('leaves a lesson before the one that earned it, and that one, as the rule has them', () => {
			const before = lesson('l0', 2.5, [line('a', NO), line('b', 1)]);
			expect(rejudged(filed, { filed: before }, passes).results).toEqual({
				...stands,
				l0: 'not-passed'
			});
		});

		it('keeps the later lesson neutral through its own correction or another’s void', () => {
			const later = lesson('l4', 4, [line('a', 3), line('b', 1)]);
			const corrected = lesson('l4', 4, [line('a', 3), line('b', 2)]);
			expect(rejudged([...filed, later], { corrected }, passes)).toMatchObject({
				results: { l3: 'incomplete', l4: 'neutral' },
				passes
			});
			expect(rejudged([...filed, later], { voided: 'l1' }, passes)).toMatchObject({
				results: { l3: 'incomplete', l4: 'neutral' },
				passes
			});
		});

		it('judges the later lesson afresh once the pass goes with the lesson that earned it', () => {
			const later = lesson('l4', 4, [line('a', 3), line('b', 1)]);
			expect(rejudged([...filed, later], { voided: 'l3' }, passes)).toEqual({
				results: { l1: 'not-passed', l2: 'not-passed', l4: 'not-passed' },
				passes: {},
				lost: [PLAN],
				gained: []
			});
		});
	});

	it('is not taken away by a correction or a void of another lesson', () => {
		const corrected = lesson('l1', 1, [line('a', 2), line('b', 2)]);
		expect(rejudged([first, repeat], { corrected }, passes)).toMatchObject({ passes, lost: [] });
		expect(rejudged([first, repeat], { voided: 'l1' }, passes)).toEqual({
			results: { l3: 'incomplete' },
			passes,
			lost: [],
			gained: []
		});
	});

	it('stays through a correction of something else on the lesson that earned it', () => {
		const sameGrades = { ...repeat, startedAt: day(4) };
		// Kept by an earlier filing, though the rules alone would no longer give it.
		const between = lesson('l2', 2, [line('a', 1), line('b', 3)]);
		expect(rejudged([first, between, repeat], { corrected: { ...between } }, passes)).toMatchObject(
			{ passes, lost: [] }
		);
		expect(rejudged([first, repeat], { corrected: sameGrades }, passes)).toMatchObject({
			passes,
			lost: []
		});
	});

	it('goes when the lesson that earned it is corrected below the minimum, or voided', () => {
		const below = lesson('l3', 3, [line('a', null), line('b', 1)]);
		expect(rejudged([first, repeat], { corrected: below }, passes)).toMatchObject({
			results: { l1: 'not-passed', l3: 'not-passed' },
			passes: {},
			lost: [PLAN]
		});
		expect(rejudged([first, repeat], { voided: 'l3' }, passes)).toMatchObject({
			passes: {},
			lost: [PLAN]
		});
	});

	it('keeps the lesson that earned it when a filing passes the plan earlier', () => {
		const earner = lesson('l2', 2, [line('a', 3)]);
		const backdated = lesson('l1', 1, [line('a', 4)]);
		expect(rejudged([earner], { filed: backdated }, { [PLAN]: 'l2' })).toEqual({
			results: { l1: 'passed', l2: 'passed' },
			passes: { [PLAN]: 'l2' },
			lost: [],
			gained: []
		});
	});
});

describe('a lesson’s lines, from its draft', () => {
	const grades = (parts: Partial<Grades> = {}): Grades => ({ ...NO_GRADES, ...parts });

	it('has one for each graded task of the plan as it is now, blank where there is no mark', () => {
		const tasks = [
			task('a'),
			task('b', { required: false }),
			task('c'),
			task('d', { statements: { knowledge: '', skill: '' } })
		];
		const marks = { a: point(4), b: NO, d: point(4), gone: point(1) };
		expect(linesOf(tasks, grades({ marks }))).toEqual([
			{ taskId: 'a', required: true, mark: point(4) },
			{ taskId: 'b', required: false, mark: NO },
			{ taskId: 'c', required: true, mark: null }
		]);
	});

	it('leaves a grade on a task no longer in the plan out of the result', () => {
		const lines = linesOf([task('a')], grades({ marks: { a: point(3), gone: point(1) } }));
		expect(lessonResult(lesson('l1', 1, lines), [])).toBe('passed');
	});
});

describe('what earlier lessons say to the next one', () => {
	const plan = { id: PLAN, tasks: [task('a'), task('b'), task('c', { required: false })] };

	it('is a first lesson when the plan has not been taught', () => {
		const other = lesson('l0', 1, [line('a', 4)], { planId: 'plan-made-up-2' });
		expect(earlierOn(plan, MIN, [])).toEqual(FIRST_LESSON);
		expect(earlierOn(plan, MIN, [other])).toEqual(FIRST_LESSON);
	});

	it('is a repeat, with the tasks whose latest grade reached the minimum', () => {
		const lessons = [
			lesson('l1', 1, [line('a', 4), line('b', 3), line('c', 4, false)]),
			lesson('l2', 2, [line('a', NO), line('b', 2), line('c', null, false)])
		];
		expect(earlierOn(plan, MIN, lessons)).toEqual({ repeat: true, metBefore: ['a', 'c'] });
	});

	it('is a repeat with nothing met after a lesson of not observed alone', () => {
		const lessons = [lesson('l1', 1, [line('a', NO), line('b', NO)])];
		expect(earlierOn(plan, MIN, lessons)).toEqual({ repeat: true, metBefore: [] });
	});

	it('takes the latest by start, whatever order the lessons were filed in', () => {
		const lessons = [lesson('l-later', 5, [line('a', 2)]), lesson('l-earlier', 2, [line('a', 4)])];
		expect(earlierOn(plan, MIN, lessons).metBefore).toEqual([]);
		expect(latestGrades(lessons, PLAN)).toEqual({ a: point(2) });
	});

	it('counts only lessons that started before the one being graded', () => {
		const lessons = [
			lesson('l1', 2, [line('a', 4)]),
			lesson('l2', 5, [line('a', 1), line('b', 4)])
		];
		expect(earlierOn(plan, MIN, lessons, day(5))).toEqual({ repeat: true, metBefore: ['a'] });
		expect(earlierOn(plan, MIN, lessons, day(2))).toEqual(FIRST_LESSON);
		expect(latestGrades(lessons, PLAN, day(5))).toEqual({ a: point(4) });
	});

	it('measures earlier grades against the minimum as it is now', () => {
		const lessons = [lesson('l1', 1, [line('a', 3), line('b', 4)])];
		expect(earlierOn(plan, 4, lessons).metBefore).toEqual(['b']);
		expect(earlierOn(plan, null, lessons).metBefore).toEqual(['a', 'b']);
	});

	it('names only tasks in the plan as it is now that take a grade', () => {
		const lessons = [lesson('l1', 1, [line('a', 4), line('gone', 4), line('d', 4)])];
		const now = {
			id: PLAN,
			tasks: [task('a'), task('d', { statements: { knowledge: '', skill: '' } })]
		};
		expect(earlierOn(now, MIN, lessons).metBefore).toEqual(['a']);
	});
});

describe('outstanding items', () => {
	const plan = { id: PLAN, tasks: [task('a'), task('b'), task('c', { required: false })] };
	const ids = (lessons: FiledLesson[], minimum: number | null = MIN, on = plan) =>
		outstandingOn(on, minimum, lessons).map((t) => t.id);

	it('are every required task before the plan is taught', () => {
		expect(ids([])).toEqual(['a', 'b']);
	});

	it('are the required tasks whose latest grade is below the minimum, or that have none', () => {
		expect(ids([lesson('l1', 1, [line('a', 3), line('b', 2), line('c', 1, false)])])).toEqual([
			'b'
		]);
		expect(ids([lesson('l1', 1, [line('a', 3), line('b', NO)])])).toEqual(['b']);
	});

	it('go by the latest grade, so a worse repeat brings one back on a passed plan', () => {
		const lessons = [
			lesson('l1', 1, [line('a', 3), line('b', 3)]),
			lesson('l2', 2, [line('a', 1), line('b', null)])
		];
		expect(standing(lessons).passedBy).toEqual({ [PLAN]: 'l1' });
		expect(ids(lessons)).toEqual(['a']);
	});

	it('go by start when a lesson was filed with an earlier start typed in', () => {
		const lessons = [
			lesson('l-later', 5, [line('a', 4), line('b', 1)]),
			lesson('l-earlier', 2, [line('a', 2), line('b', 3)])
		];
		expect(ids(lessons)).toEqual(['b']);
	});

	it('follow the plan as it is now: a task added, taken out, or made required', () => {
		const lessons = [lesson('l1', 1, [line('a', 3), line('b', 1), line('c', 2, false)])];
		const now = { id: PLAN, tasks: [task('a'), task('c'), task('new')] };
		expect(ids(lessons, MIN, now)).toEqual(['c', 'new']);
	});

	it('are only ungraded tasks when the plan has no minimum', () => {
		expect(ids([lesson('l1', 1, [line('a', 1), line('b', NO)])], null)).toEqual(['b']);
	});
});

describe('the passes that count', () => {
	const plans = [
		{ id: 'p1', isExam: false },
		{ id: 'p2', isExam: false },
		{ id: 'exam', isExam: true },
		{ id: 'p3', isExam: false }
	];

	it('are those on the edition’s lesson plans', () => {
		expect(countingPasses(plans, ['p1', 'p3'])).toEqual(new Set(['p1', 'p3']));
	});

	it('leave a plan added to the edition still to pass', () => {
		const before = plans.filter((p) => p.id !== 'p2');
		expect(plansOutstanding(before, countingPasses(before, ['p1', 'p3']))).toEqual([]);
		expect(plansOutstanding(plans, countingPasses(plans, ['p1', 'p3']))).toEqual([plans[1]]);
	});

	it('drop a pass on a plan taken out of the edition', () => {
		expect(countingPasses(plans, ['p1', 'gone'])).toEqual(new Set(['p1']));
	});

	it('say what is still to pass, or nothing once it is all passed', () => {
		const coded = plans.map((p) => ({ ...p, code: p.id.toUpperCase() }));
		expect(stillToPass(plansOutstanding(coded, ['p1']))).toBe('Still to pass: P2, P3.');
		expect(stillToPass(plansOutstanding(coded, ['p1', 'p2', 'p3']))).toBeNull();
	});

	it('never count an exam plan, as passed or as still to pass', () => {
		expect(countingPasses(plans, ['exam', 'p1'])).toEqual(new Set(['p1']));
		expect(plansOutstanding(plans, ['p1', 'p2', 'p3'])).toEqual([]);
	});

	it('list what is still to pass in the course’s order, credits counted as settled', () => {
		expect(plansOutstanding(plans, []).map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
		expect(plansOutstanding(plans, ['p2']).map((p) => p.id)).toEqual(['p1', 'p3']);
	});

	it('read a pass from the lessons filed', () => {
		const filed = [
			lesson('l1', 1, [line('a', 3)], { planId: 'p1' }),
			lesson('l2', 2, [line('a', 1)], { planId: 'p2' }),
			lesson('l3', 3, [line('a', 4)], { planId: 'gone' })
		];
		expect(countingPasses(plans, Object.keys(standing(filed).passedBy))).toEqual(new Set(['p1']));
	});
});

describe('each lesson plan’s standing', () => {
	const plans = [
		{ id: 'p1', isExam: false },
		{ id: 'p2', isExam: false },
		{ id: 'exam', isExam: true },
		{ id: 'p3', isExam: false }
	];
	/** A lesson with the result its gradesheet stores. */
	const stored = (filed: FiledLesson, result: LessonResult) => ({ ...filed, result });
	const rows = (filed: ReturnType<typeof stored>[], passed: string[]) =>
		planStandings(plans, filed, passed).map((row) => [row.plan.id, row.lessons, row.standing]);

	it('is not started with no lessons, and leaves the exam out', () => {
		expect(rows([], [])).toEqual([
			['p1', 0, 'not-started'],
			['p2', 0, 'not-started'],
			['p3', 0, 'not-started']
		]);
	});

	it('is passed once passed, after a worse repeat too, counting every lesson', () => {
		const filed = [
			stored(lesson('l1', 1, [line('a', 3)], { planId: 'p1' }), 'passed'),
			stored(lesson('l2', 2, [line('a', 1)], { planId: 'p1' }), 'neutral')
		];
		expect(rows(filed, ['p1'])[0]).toEqual(['p1', 2, 'passed']);
	});

	it('is the latest lesson’s result by start, otherwise', () => {
		const filed = [
			stored(lesson('l2', 5, [line('a', 1)], { planId: 'p2' }), 'not-passed'),
			stored(lesson('l1', 2, [line('a', 3)], { planId: 'p2' }), 'incomplete')
		];
		expect(rows(filed, [])[1]).toEqual(['p2', 2, 'not-passed']);
	});

	it('takes passed from the passes kept, not the lessons alone', () => {
		const filed = [stored(lesson('l1', 1, [line('a', 1)], { planId: 'p3' }), 'not-passed')];
		expect(rows(filed, ['p3'])[2]).toEqual(['p3', 1, 'passed']);
	});

	it('shows the result the gradesheet stores, and judges nothing again from its lines', () => {
		// Its lines alone would pass; the stored result is what every page shows.
		const filed = [stored(lesson('l1', 1, [line('a', 3)], { planId: 'p2' }), 'incomplete')];
		expect(rows(filed, [])[1]).toEqual(['p2', 1, 'incomplete']);
	});
});

describe('next', () => {
	const plans = [
		{ id: 'p1', isExam: false },
		{ id: 'p2', isExam: false },
		{ id: 'exam', isExam: true },
		{ id: 'p3', isExam: false },
		{ id: 'final-exam', isExam: true }
	];
	const preset = (taught: string, result: Parameters<typeof nextPreset>[2], settled: string[]) =>
		nextPreset(plans, taught, result, settled)?.id ?? null;

	it('is the following lesson plan on a pass', () => {
		expect(preset('p1', 'passed', [])).toBe('p2');
	});

	it('skips an exam plan', () => {
		expect(preset('p2', 'passed', ['p1'])).toBe('p3');
	});

	it('is the same plan when the lesson did not pass, or was a repeat that fell short', () => {
		expect(preset('p2', 'not-passed', ['p1'])).toBe('p2');
		expect(preset('p1', 'neutral', ['p1'])).toBe('p1');
	});

	it('is the first plan still outstanding after a pass on the last', () => {
		expect(preset('p3', 'passed', ['p1'])).toBe('p2');
		expect(preset('p3', 'passed', [])).toBe('p1');
	});

	it('is none when a pass on the last leaves nothing outstanding', () => {
		expect(preset('p3', 'passed', ['p1', 'p2'])).toBeNull();
		expect(preset('p3', 'passed', ['p1', 'p2', 'p3'])).toBeNull();
	});

	it('is the first plan outstanding when the plan taught is no longer in the edition', () => {
		expect(preset('gone', 'passed', [])).toBe('p1');
		expect(preset('gone', 'not-passed', [])).toBe('p1');
		expect(preset('gone', 'passed', ['p1'])).toBe('p2');
		expect(preset('gone', 'neutral', ['p1', 'p2'])).toBe('p3');
	});

	it('is none when the plan taught left the edition and nothing is outstanding', () => {
		expect(preset('gone', 'passed', ['p1', 'p2', 'p3'])).toBeNull();
	});

	it('never presets an exam, even for a plan that left the edition', () => {
		expect(preset('gone', 'passed', ['p1', 'p2', 'p3', 'exam', 'final-exam'])).toBeNull();
		expect(preset('gone', 'passed', ['p1', 'p2'])).toBe('p3');
	});

	it('may be set to any lesson plan of the edition that is not an exam', () => {
		expect(mayBeNext(plans, 'p1')).toBe(true);
		expect(mayBeNext(plans, 'p3')).toBe(true);
		expect(mayBeNext(plans, 'exam')).toBe(false);
		expect(mayBeNext(plans, 'gone')).toBe(false);
	});
});

describe('credit, from placing', () => {
	const plans = [
		{ id: 'p1', isExam: false },
		{ id: 'p2', isExam: false },
		{ id: 'exam', isExam: true },
		{ id: 'p3', isExam: false },
		{ id: 'final-exam', isExam: true }
	];

	it('credits every lesson plan before the one placed at, exams left out', () => {
		expect(creditedBefore(plans, 'p3')).toEqual(['p1', 'p2']);
		expect(creditedBefore(plans, 'p2')).toEqual(['p1']);
	});

	it('credits nothing at the first plan, or at a plan not in the edition', () => {
		expect(creditedBefore(plans, 'p1')).toEqual([]);
		expect(creditedBefore(plans, 'gone')).toEqual([]);
	});

	it('settles the credited plans beside the passes that count', () => {
		const settled = settledPlans(plans, {
			lessonPasses: { p3: 'l1', gone: 'l2' },
			creditedPlanIds: ['p1', 'p2']
		});
		expect(settled).toEqual(new Set(['p1', 'p2', 'p3']));
		expect(plansOutstanding(plans, settled)).toEqual([]);
	});

	it('settles only the passes with none credited, and never an exam or a plan gone', () => {
		expect(settledPlans(plans, { lessonPasses: { p1: 'l1' }, creditedPlanIds: null })).toEqual(
			new Set(['p1'])
		);
		expect(
			settledPlans(plans, { lessonPasses: null, creditedPlanIds: ['exam', 'gone', 'p2'] })
		).toEqual(new Set(['p2']));
	});

	it('shows a credited plan as credited, a credited plan later graded too, and the rest as before', () => {
		const filed = [
			{ ...lesson('l1', 1, [line('a', 1)], { planId: 'p2' }), result: 'not-passed' as const },
			{ ...lesson('l2', 2, [line('a', 1)], { planId: 'p3' }), result: 'not-passed' as const }
		];
		expect(
			planStandings(plans, filed, [], ['p1', 'p2']).map((row) => [
				row.plan.id,
				row.lessons,
				row.standing
			])
		).toEqual([
			['p1', 0, 'credited'],
			['p2', 1, 'credited'],
			['p3', 1, 'not-passed']
		]);
	});

	it('counts the plans passed or credited out of the plans that are not exams', () => {
		expect(
			passedOf(plans, { lessonPasses: { p3: 'l1', exam: 'l2' }, creditedPlanIds: ['p1'] })
		).toEqual({ passed: 2, of: 3 });
		expect(passedOf(plans, { lessonPasses: null, creditedPlanIds: null })).toEqual({
			passed: 0,
			of: 3
		});
	});

	it('makes the next after a pass the first plan neither passed nor credited', () => {
		expect(
			nextPreset(
				plans,
				'p3',
				'passed',
				settledPlans(plans, {
					lessonPasses: null,
					creditedPlanIds: ['p1']
				})
			)?.id
		).toBe('p2');
	});
});

describe('tasks met nowhere', () => {
	const first = lesson('l1', 1, [line('a', 4), line('b', 2)]);
	const repeat = lesson('l2', 2, [line('a', null), line('b', 3)]);

	it('names each lesson’s required tasks with no grade that no earlier lesson meets', () => {
		expect(standing([first, repeat]).unmet).toEqual({});
		// Not observed and blank alike; an optional task never.
		const third = lesson('l3', 3, [line('a', NO), line('b', null), line('c', NO, false)]);
		expect(standing([repeat, third]).unmet).toEqual({ l2: ['a'], l3: ['a'] });
		expect(standing([first, repeat, third]).unmet).toEqual({});
	});

	it('names a later lesson a void makes Incomplete, with the task it leaves met nowhere', () => {
		expect(madeIncomplete([first, repeat], { voided: 'l1' }, {})).toEqual([
			{ id: 'l2', startedAt: day(2), taskIds: ['a'] }
		]);
	});

	it('names one a correction makes Incomplete, and never the lesson corrected', () => {
		const corrected = lesson('l1', 1, [line('a', 2), line('b', 2)]);
		expect(madeIncomplete([first, repeat], { corrected }, {})).toEqual([
			{ id: 'l2', startedAt: day(2), taskIds: ['a'] }
		]);
		const repeatWorse = lesson('l2', 2, [line('a', null), line('b', 1)]);
		expect(madeIncomplete([first, repeat], { corrected: repeatWorse }, {})).toEqual([]);
	});

	it('names none that stays met, or that falls short below the minimum, or that a kept pass makes neutral', () => {
		// "a" met again by a lesson in between.
		const between = lesson('l1b', 1.5, [line('a', 3), line('b', 2)]);
		expect(madeIncomplete([first, between, repeat], { voided: 'l1' }, {})).toEqual([]);
		// Not passed wins over incomplete.
		const below = lesson('l2', 2, [line('a', null), line('b', 1)]);
		expect(madeIncomplete([first, below], { voided: 'l1' }, {})).toEqual([]);
		// The plan's pass is kept by a lesson before the repeat, so the repeat is neutral.
		const earned = lesson('l0', 0.5, [line('a', 1), line('b', 3)], { planId: PLAN });
		const passedFirst = lesson('l1', 1, [line('a', 4), line('b', 3)]);
		expect(
			madeIncomplete([earned, passedFirst, repeat], { voided: 'l1' }, { [PLAN]: 'l0' })
		).toEqual([]);
	});

	it('names no task already met nowhere before', () => {
		const lacking = lesson('l2', 2, [line('a', null), line('b', null)]);
		const onlyB = lesson('l1', 1, [line('a', 1), line('b', 4)]);
		// "a" was met nowhere already; voiding the first leaves "b" met nowhere too.
		expect(madeIncomplete([onlyB, lacking], { voided: 'l1' }, {})).toEqual([
			{ id: 'l2', startedAt: day(2), taskIds: ['b'] }
		]);
	});
});
