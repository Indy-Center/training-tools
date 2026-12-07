import { describe, expect, it } from 'vitest';
import { initialsChip, levelBadge, levelsHeld, roleWords, slotsPill } from './teacher-roster';

describe('slotsPill', () => {
	it('is yellow with the open slots said, while there is room', () => {
		expect(slotsPill({ total: 3, used: 1 }, 'active')).toEqual({
			variant: 'yellow',
			text: '1 / 3',
			words: '2 open'
		});
	});

	it('is green and "Full" at exactly their slots', () => {
		expect(slotsPill({ total: 2, used: 2 }, 'active')).toEqual({
			variant: 'green',
			text: '2 / 2',
			words: 'Full'
		});
	});

	it('is grey at 0 / 0, a teacher with no slots and no students', () => {
		expect(slotsPill({ total: 0, used: 0 }, 'active')).toEqual({
			variant: 'gray',
			text: '0 / 0',
			words: 'Full'
		});
	});

	it('is red and says by how many when over', () => {
		expect(slotsPill({ total: 1, used: 3 }, 'active')).toEqual({
			variant: 'red',
			text: '3 / 1',
			words: 'Over by 2'
		});
	});

	it('is gray with an unset total as "—" and "Not set"', () => {
		expect(slotsPill({ total: null, used: 2 }, 'active')).toEqual({
			variant: 'gray',
			text: '2 / —',
			words: 'Not set'
		});
	});

	it('is an orange "LOA" with no count for a teacher on LOA', () => {
		expect(slotsPill({ total: 3, used: 1 }, 'loa')).toEqual({
			variant: 'orange',
			text: 'LOA',
			words: null
		});
		expect(slotsPill({ total: null, used: 0 }, 'loa')).toEqual({
			variant: 'orange',
			text: 'LOA',
			words: null
		});
	});
});

describe('levelBadge', () => {
	it('gives each level its short form, colour and full name for screen readers', () => {
		expect(levelBadge('training')).toEqual({
			short: 'Trn',
			label: 'Training',
			variant: 'yellow'
		});
		expect(levelBadge('teacher')).toEqual({ short: 'T', label: 'Teacher', variant: 'sky' });
		expect(levelBadge('evaluator')).toEqual({
			short: 'T+E',
			label: 'Teacher and Evaluator',
			variant: 'green'
		});
	});

	it('is a dash with "No Qual" and no badge for no level', () => {
		expect(levelBadge(null)).toEqual({ short: '–', label: 'No Qual', variant: null });
	});
});

describe('initialsChip', () => {
	it('shows the pair, read as operating initials', () => {
		expect(initialsChip('JR')).toEqual({ shown: 'JR', hidden: ', operating initials' });
	});

	it('shows a dash, read as "No initials", for a teacher with none', () => {
		expect(initialsChip(null)).toEqual({ shown: '—', hidden: 'No initials' });
	});
});

describe('roleWords', () => {
	it('says each role in words, instructor first', () => {
		expect(roleWords(['MTR'])).toBe('Mentor');
		expect(roleWords(['INS'])).toBe('Instructor');
		expect(roleWords(['MTR', 'INS'])).toBe('Instructor and Mentor');
		expect(roleWords([])).toBe('');
	});
});

describe('levelsHeld', () => {
	it('lists the courses at each level held, strongest first, in the order given', () => {
		expect(
			levelsHeld({ 'S-GC': 'evaluator', 'A-GC': 'teacher', 'S-LC': 'training', 'A-LC': 'teacher' })
		).toEqual([
			{ level: 'evaluator', label: 'Teacher and Evaluator', codes: ['S-GC'] },
			{ level: 'teacher', label: 'Teacher', codes: ['A-GC', 'A-LC'] },
			{ level: 'training', label: 'Training', codes: ['S-LC'] }
		]);
	});

	it('is empty for a teacher with no qualifications', () => {
		expect(levelsHeld({ 'S-GC': null, 'A-GC': null })).toEqual([]);
	});
});
