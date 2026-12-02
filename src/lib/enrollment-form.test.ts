import { describe, expect, it } from 'vitest';
import {
	answersToFix,
	answersToFixTitle,
	firstCourse,
	focusTarget,
	REFUSAL_ID,
	showsAcademyNote
} from './enrollment-form';

describe('firstCourse', () => {
	it('chooses the one course on offer', () => {
		expect(firstCourse(['A-GC'], null)).toBe('A-GC');
	});

	it('chooses the first of two at load', () => {
		expect(firstCourse(['S-LC', 'A-GC'], undefined)).toBe('S-LC');
	});

	it('keeps the choice a refused form sent back', () => {
		expect(firstCourse(['S-LC', 'A-GC'], { values: { course: 'A-GC' } })).toBe('A-GC');
	});

	it('goes back to the first when a refused form sent none', () => {
		expect(firstCourse(['S-LC', 'A-GC'], { values: { course: '' } })).toBe('S-LC');
	});

	it('goes back to the first when what came back is no longer offered', () => {
		expect(firstCourse(['S-LC', 'A-GC'], { values: { course: 'E-RC' } })).toBe('S-LC');
	});
});

describe('showsAcademyNote', () => {
	it('shows for a course with a VATUSA Academy course', () => {
		expect(showsAcademyNote('S-LC')).toBe(true);
	});

	it('does not for one without', () => {
		expect(showsAcademyNote('A-GC')).toBe(false);
	});
});

describe('answersToFix', () => {
	const courses = ['S-LC', 'A-GC'];

	it('is empty with no answer from the action', () => {
		expect(answersToFix(null, courses)).toEqual([]);
	});

	it('is empty for a refusal of the whole form', () => {
		expect(
			answersToFix({ formError: 'You already have an open training request.' }, courses)
		).toEqual([]);
	});

	it('lists every field error in page order, each with the control it links to', () => {
		const form = {
			errors: {
				notificationPreference: 'Choose how training staff should contact you.',
				availability: 'Tell us roughly when you are available to train.',
				course: 'Choose the course you want to take.'
			},
			agreedError: 'Please confirm you have read what we ask of you.'
		};
		expect(answersToFix(form, courses)).toEqual([
			{ message: 'Choose the course you want to take.', controlId: 'course-S-LC' },
			{ message: 'Tell us roughly when you are available to train.', controlId: 'availability' },
			{ message: 'Choose how training staff should contact you.', controlId: 'contact-discord' },
			{ message: 'Please confirm you have read what we ask of you.', controlId: 'agreed' }
		]);
	});

	it('lists the agreement alone when it is the only answer to fix', () => {
		expect(
			answersToFix(
				{ errors: {}, agreedError: 'Please confirm you have read what we ask of you.' },
				courses
			)
		).toEqual([
			{ message: 'Please confirm you have read what we ask of you.', controlId: 'agreed' }
		]);
	});
});

describe('answersToFixTitle', () => {
	it('says one', () => {
		expect(answersToFixTitle(1)).toBe('One answer needs fixing');
	});

	it('counts more', () => {
		expect(answersToFixTitle(3)).toBe('3 answers need fixing');
	});
});

describe('focusTarget', () => {
	const courses = ['A-GC'];

	it('is nothing with no answer from the action', () => {
		expect(focusTarget(undefined, courses)).toBeNull();
	});

	it('is the first invalid control after field errors', () => {
		expect(
			focusTarget(
				{
					errors: { availability: 'Tell us roughly when you are available to train.' },
					agreedError: 'Please confirm you have read what we ask of you.'
				},
				courses
			)
		).toBe('availability');
	});

	it('is the refusal alone for a refusal of the whole form', () => {
		expect(
			focusTarget(
				{
					formError:
						"We couldn't check your controlling hours with VATSIM. Please try again in a few minutes."
				},
				courses
			)
		).toBe(REFUSAL_ID);
	});
});
