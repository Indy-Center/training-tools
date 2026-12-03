import { describe, expect, it } from 'vitest';
import {
	FIRST_LESSON,
	NO_GRADES,
	alreadyPassed,
	gradedCount,
	gradedTasks,
	giveMark,
	isBelowMinimum,
	isGraded,
	markRest,
	outstandingItems,
	reachesMinimum,
	setAll,
	setAllChanges,
	setAllTasks,
	tasksStillInPlan,
	type Earlier,
	type GradeMark,
	type Grades
} from './grading';
import { fakeGradePoint, fakeLessonPlan } from '$lib/testing/cms';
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
const MINIMUM = fakeGradePoint(3);
const MIN = MINIMUM.position;

const grades = (parts: Partial<Grades> = {}): Grades => ({ ...NO_GRADES, ...parts });

/** A repeat where the tasks named were met in an earlier lesson. */
const repeat = (...met: string[]): Earlier => ({ repeat: true, metBefore: met });

describe('what is graded', () => {
	it('grades a task with a knowledge or a skill statement, and not one with neither', () => {
		expect(isGraded(task('a'))).toBe(true);
		expect(isGraded(task('b', { statements: { knowledge: 'Knows it.', skill: '' } }))).toBe(true);
		expect(isGraded(task('c', { statements: { knowledge: '', skill: 'Does it.' } }))).toBe(true);
		expect(isGraded(task('d', { statements: { knowledge: ' ', skill: '' } }))).toBe(false);
	});

	it('lists the plan tasks that take a grade, in the plan’s order', () => {
		const plan = fakeLessonPlan('X-GC-1');
		expect(gradedTasks(plan.tasks).map((t) => t.id)).toEqual(['plan-x-gc-1-t1']);
	});

	it('counts each task given a grade or not observed', () => {
		const tasks = [task('a'), task('b'), task('c')];
		expect(gradedCount(tasks, grades())).toBe(0);
		expect(
			gradedCount(tasks, grades({ marks: { a: point(2), b: 'not-observed', gone: point(4) } }))
		).toBe(2);
	});
});

describe('below the minimum', () => {
	it('is a grade under the minimum’s place on the scale, never not observed', () => {
		expect(isBelowMinimum(point(2), MIN)).toBe(true);
		expect(isBelowMinimum(point(3), MIN)).toBe(false);
		expect(isBelowMinimum(point(4), MIN)).toBe(false);
		expect(isBelowMinimum('not-observed', MIN)).toBe(false);
		expect(isBelowMinimum(undefined, MIN)).toBe(false);
	});

	it('is never so when the plan has no minimum', () => {
		expect(isBelowMinimum(point(1), null)).toBe(false);
	});

	it('is reached by a grade at or above it, never by not observed or a blank', () => {
		expect(reachesMinimum(point(2), MIN)).toBe(false);
		expect(reachesMinimum(point(3), MIN)).toBe(true);
		expect(reachesMinimum(point(1), null)).toBe(true);
		expect(reachesMinimum('not-observed', MIN)).toBe(false);
		expect(reachesMinimum('not-observed', null)).toBe(false);
		expect(reachesMinimum(null, MIN)).toBe(false);
		expect(reachesMinimum(undefined, null)).toBe(false);
	});

	it('keeps the reason and the comment while the grade stays below', () => {
		const before = grades({
			marks: { a: point(2) },
			reasons: { a: 'skill' },
			comments: { a: 'Missed the readback.' }
		});
		expect(giveMark(before, 'a', point(1), MIN)).toEqual(
			grades({
				marks: { a: point(1) },
				reasons: { a: 'skill' },
				comments: { a: 'Missed the readback.' }
			})
		);
	});

	it('clears the reason and keeps the comment when the grade is raised to the minimum or above', () => {
		const before = grades({
			marks: { a: point(2) },
			reasons: { a: 'skill' },
			comments: { a: 'Missed the readback.' }
		});
		expect(giveMark(before, 'a', point(3), MIN)).toEqual(
			grades({ marks: { a: point(3) }, comments: { a: 'Missed the readback.' } })
		);
	});

	it('clears the reason when the task is marked not observed', () => {
		const before = grades({ marks: { a: point(1) }, reasons: { a: 'knowledge' } });
		expect(giveMark(before, 'a', 'not-observed', MIN)).toEqual(
			grades({ marks: { a: 'not-observed' } })
		);
	});
});

describe('set all to the minimum', () => {
	const tasks = [
		task('a'),
		task('b', { required: false }),
		task('c'),
		task('h', { statements: { knowledge: '', skill: '' } })
	];

	it('sets every graded task on a first lesson', () => {
		expect(setAllTasks(tasks, FIRST_LESSON).map((t) => t.id)).toEqual(['a', 'b', 'c']);
	});

	it('sets only the outstanding items on a repeat: required, and not met before', () => {
		expect(setAllTasks(tasks, repeat('a')).map((t) => t.id)).toEqual(['c']);
	});

	it('gives the minimum, keeps comments and clears reasons', () => {
		const before = grades({
			marks: { a: point(1), b: 'not-observed' },
			reasons: { a: 'decision-making' },
			comments: { a: 'Rushed it.' }
		});
		const min = point(MIN);
		expect(setAll(tasks, before, MINIMUM, FIRST_LESSON)).toEqual(
			grades({ marks: { a: min, b: min, c: min }, comments: { a: 'Rushed it.' } })
		);
	});

	it('leaves alone what it does not set on a repeat', () => {
		const before = grades({ marks: { a: point(1) }, reasons: { a: 'skill' } });
		expect(setAll(tasks, before, MINIMUM, repeat('a'))).toEqual(
			grades({ marks: { a: point(1), c: point(MIN) }, reasons: { a: 'skill' } })
		);
	});

	it('counts the grades and not-observed marks it would change, to ask first', () => {
		expect(setAllChanges(tasks, grades(), MINIMUM, FIRST_LESSON)).toBe(0);
		expect(setAllChanges(tasks, grades({ marks: { a: point(MIN) } }), MINIMUM, FIRST_LESSON)).toBe(
			0
		);
		expect(
			setAllChanges(
				tasks,
				grades({ marks: { a: point(4), b: 'not-observed', c: point(MIN) } }),
				MINIMUM,
				FIRST_LESSON
			)
		).toBe(2);
	});

	it('counts only the outstanding items on a repeat', () => {
		const given = grades({ marks: { a: point(4), c: 'not-observed' } });
		expect(setAllChanges(tasks, given, MINIMUM, repeat('a'))).toBe(1);
	});
});

describe('mark the rest not observed', () => {
	const tasks = [
		task('a'),
		task('b', { required: false }),
		task('c'),
		task('h', { statements: { knowledge: '', skill: '' } })
	];

	it('marks every graded task with no mark on a first lesson, and keeps what is given', () => {
		const before = grades({ marks: { a: point(2) }, reasons: { a: 'skill' } });
		expect(markRest(tasks, before, FIRST_LESSON)).toEqual(
			grades({
				marks: { a: point(2), b: 'not-observed', c: 'not-observed' },
				reasons: { a: 'skill' }
			})
		);
	});

	it('leaves blank the tasks already met on a repeat', () => {
		expect(markRest(tasks, grades(), repeat('a', 'b'))).toEqual(
			grades({ marks: { c: 'not-observed' } })
		);
	});
});

describe('on a repeat', () => {
	const tasks = [
		task('a'),
		task('b'),
		task('c'),
		task('o', { required: false }),
		task('h', { statements: { knowledge: '', skill: '' } })
	];

	it('counts the outstanding items: required tasks not met now, or by an earlier lesson where there is no grade now', () => {
		const earlier = repeat('a', 'b');
		expect(outstandingItems(tasks, grades(), earlier, MIN).map((t) => t.id)).toEqual(['c']);
		// A grade now counts over the earlier one, and not observed is no grade.
		const given = grades({ marks: { a: point(2), b: 'not-observed', c: point(4) } });
		expect(outstandingItems(tasks, given, earlier, MIN).map((t) => t.id)).toEqual(['a']);
	});

	it('names the tasks already passed and not graded now, which the chip filters out', () => {
		const given = grades({ marks: { b: point(4) } });
		expect(alreadyPassed(tasks, given, repeat('a', 'b', 'o')).map((t) => t.id)).toEqual(['a', 'o']);
	});

	it('has nothing already passed on a first lesson', () => {
		expect(alreadyPassed(tasks, grades(), FIRST_LESSON)).toEqual([]);
	});
});

describe('an edit to the edition', () => {
	it('takes a removed task’s mark, reason and comment with it, and keeps the rest', () => {
		const before = grades({
			marks: { a: point(1), gone: point(2) },
			reasons: { a: 'skill', gone: 'knowledge' },
			comments: { gone: 'Gone with its task.', a: 'Stays.' }
		});
		expect(tasksStillInPlan(before, [task('a'), task('new')])).toEqual(
			grades({ marks: { a: point(1) }, reasons: { a: 'skill' }, comments: { a: 'Stays.' } })
		);
	});
});
