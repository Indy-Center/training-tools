import { describe, expect, it } from 'vitest';
import { LESSON_RESULTS } from '$lib/db/schema/gradesheets';
import {
	LESSON_RESULT,
	RESULT_BADGE,
	RESULT_LABELS,
	RESULT_WORDS,
	STANDING_BADGE
} from './lesson-result';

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

	it('names each in a sentence by its label, in lower case', () => {
		expect(RESULT_WORDS).toEqual({
			passed: 'passed',
			'not-passed': 'not passed',
			incomplete: 'incomplete',
			neutral: 'already passed'
		});
	});

	it('gives incomplete a yellow badge, and not passed an orange one', () => {
		expect(RESULT_BADGE.incomplete).toEqual({ label: 'Incomplete', variant: 'yellow' });
		expect(RESULT_BADGE['not-passed']).toEqual({ label: 'Not passed', variant: 'orange' });
		expect(RESULT_BADGE.passed).toEqual({ label: 'Passed', variant: 'green' });
	});

	it('gives a repeat short of a plan already passed a grey badge', () => {
		expect(LESSON_RESULT.neutral).toEqual({ label: 'Already passed', variant: 'gray' });
		expect(RESULT_BADGE.neutral).toEqual({ label: 'Already passed', variant: 'gray' });
	});

	it('badges a lesson plan’s standing: a result’s own, a pass for a short repeat, or none filed', () => {
		expect(STANDING_BADGE).toEqual({
			credited: { label: 'Credit', variant: 'gray' },
			passed: { label: 'Passed', variant: 'green' },
			neutral: { label: 'Passed', variant: 'green' },
			'not-passed': { label: 'Not passed', variant: 'orange' },
			incomplete: { label: 'Incomplete', variant: 'yellow' },
			'not-started': { label: 'Not started', variant: 'gray' }
		});
	});
});
