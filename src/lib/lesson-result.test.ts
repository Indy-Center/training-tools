import { describe, expect, it } from 'vitest';
import { LESSON_RESULTS } from '$lib/db/schema/gradesheets';
import { LESSON_RESULT, RESULT_LABELS, STANDING_BADGE } from './lesson-result';

describe('a lesson’s result, as it is worded', () => {
	it('labels every result a gradesheet can keep', () => {
		expect(Object.keys(LESSON_RESULT).sort()).toEqual([...LESSON_RESULTS].sort());
		expect(RESULT_LABELS).toEqual({
			passed: 'Passed',
			'not-passed': 'Not passed',
			incomplete: 'Incomplete',
			neutral: 'Already passed'
		});
	});

	it('shows a plan whose latest lesson was a repeat short of a pass as passed', () => {
		expect(STANDING_BADGE.neutral).toEqual(STANDING_BADGE.passed);
	});
});
