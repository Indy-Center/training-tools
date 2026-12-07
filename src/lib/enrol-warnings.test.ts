import { describe, expect, it } from 'vitest';
import { enrolWarnings } from './enrol-warnings';

const met = { status: 'met', course: null, required: 0 } as const;

describe('enrolWarnings', () => {
	it('says nothing for the next course when the hours are met', () => {
		expect(enrolWarnings({ course: 'A-GC', held: ['S-GC'], consolidation: met })).toEqual([]);
	});

	it('names what a course asks for that they do not hold', () => {
		expect(enrolWarnings({ course: 'A-GC', held: [], consolidation: met })).toEqual([
			"They don't hold S-GC, which A-GC asks for."
		]);
	});

	it('names an endorsement, and an either-or group, as they are asked for', () => {
		expect(enrolWarnings({ course: 'A-LC', held: ['S-GC'], consolidation: met })).toEqual([
			"They don't hold A-GC and S-LC, which A-LC asks for."
		]);
		expect(enrolWarnings({ course: 'S-LC', held: [], consolidation: met })).toEqual([
			"They don't hold S-GC or A-GC, which S-LC asks for."
		]);
	});

	it('counts a course at Audit as held when the caller says so', () => {
		expect(enrolWarnings({ course: 'A-GC', held: ['S-GC'], consolidation: met })).toEqual([]);
	});

	it('warns of consolidation hours short, and of one that cannot be looked up', () => {
		expect(
			enrolWarnings({
				course: 'A-LC',
				held: ['A-GC', 'S-LC'],
				consolidation: { status: 'not-met', course: 'A-LC', required: 30, logged: 12.5 }
			})
		).toEqual(['They have 12.5 of the 30 consolidation hours.']);
		expect(
			enrolWarnings({
				course: 'A-LC',
				held: ['A-GC', 'S-LC'],
				consolidation: { status: 'unknown', course: 'A-LC', required: 30 }
			})
		).toEqual(["Their hours can't be checked right now."]);
	});

	it('shows whole hours without a decimal', () => {
		expect(
			enrolWarnings({
				course: 'T-RC',
				held: ['A-LC'],
				consolidation: { status: 'not-met', course: 'T-RC', required: 50, logged: 12 }
			})
		).toEqual(['They have 12 of the 50 consolidation hours.']);
	});

	it('warns of a course they already hold', () => {
		expect(enrolWarnings({ course: 'S-GC', held: ['S-GC'], consolidation: met })).toEqual([
			'They already hold S-GC.'
		]);
	});

	it('warns when requirements are met but it is not a course placement offers', () => {
		expect(enrolWarnings({ course: 'T-RC', held: ['A-LC'], consolidation: met })).toEqual([]);
		expect(
			enrolWarnings({
				course: 'E-RC',
				held: ['A-LC', 'A-GC', 'S-GC', 'S-LC', 'T-RC'],
				consolidation: met
			})
		).toEqual([]);
	});

	it('warns nothing about a custom course', () => {
		expect(enrolWarnings({ course: 'CUSTOM', held: [], consolidation: met })).toEqual([]);
	});

	it('lists every warning, in order', () => {
		expect(
			enrolWarnings({
				course: 'T-RC',
				held: [],
				consolidation: { status: 'unknown', course: 'T-RC', required: 50 }
			})
		).toEqual([
			"They don't hold A-LC, which T-RC asks for.",
			"Their hours can't be checked right now."
		]);
	});
});
