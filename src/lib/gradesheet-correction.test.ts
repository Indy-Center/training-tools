import { describe, expect, it } from 'vitest';
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import {
	correctedLines,
	correctionGrades,
	checkCorrection,
	gradesFromForm,
	type CorrectionSheet
} from './gradesheet-correction';

const point = (position: number) => ({
	position,
	number: position,
	label: ['Not yet', 'Nearly', 'Steady', 'Sharp'][position - 1]
});
const scale = [1, 2, 3, 4].map((p) => ({ ...point(p), description: '' }));

const line = (n: number, mark: Gradesheet['lines'][number]['mark'], required = true) => ({
	taskId: `t${n}`,
	number: `1.${n}`,
	name: `Made-up task ${n}`,
	required,
	mark,
	reason: null,
	comment: ''
});

const sheet = (
	lines: Gradesheet['lines'],
	over: Partial<CorrectionSheet> = {}
): CorrectionSheet => ({
	id: 'sheet-1',
	lessonPlanId: 'plan-1',
	lines,
	minimum: scale[2],
	scale,
	startedAt: new Date('2026-11-10T15:00:00Z'),
	...over
});

const NOW = new Date('2026-11-12T12:00:00Z');
const fields = {
	start: '2026-11-10T15:00:00.000Z',
	duration: '1:00',
	position: 'ZID_GND',
	generalComments: ''
};

describe('correctionGrades', () => {
	it('reads each line as the grade it carries', () => {
		const grades = correctionGrades([line(1, point(3)), line(2, 'not-observed', false)]);
		expect(grades.marks).toEqual({
			t1: { position: 3, number: 3, label: 'Steady' },
			t2: 'not-observed'
		});
	});
});

describe('gradesFromForm', () => {
	it('reads marks by place on the gradesheet’s own scale, and N/O', () => {
		const form = new FormData();
		form.set('mark-t1', '2');
		form.set('mark-t2', 'no');
		form.set('reason-t1', 'skill');
		form.set('comment-t1', ' Missed it. ');
		const s = sheet([line(1, point(3)), line(2, point(3), false)]);
		expect(gradesFromForm(s, form)).toEqual({
			marks: { t1: { position: 2, number: 2, label: 'Nearly' }, t2: 'not-observed' },
			reasons: { t1: 'skill' },
			comments: { t1: ' Missed it. ' }
		});
	});

	it('leaves a task with no mark or an unknown place blank', () => {
		const form = new FormData();
		form.set('mark-t1', '9');
		const s = sheet([line(1, point(3)), line(2, point(3))]);
		expect(gradesFromForm(s, form).marks).toEqual({});
	});
});

describe('checkCorrection', () => {
	it('accepts the gradesheet as it is', () => {
		const s = sheet([line(1, point(3))]);
		const check = checkCorrection({
			sheet: s,
			others: [],
			fields,
			positions: ['ZID_GND'],
			now: NOW
		});
		expect(check.ok).toBe(true);
		expect(check.result).toBe('passed');
	});

	it('asks a reason and a comment of a grade below the minimum, as Finish does', () => {
		const s = sheet([line(1, point(3))]);
		const grades = correctionGrades([line(1, point(1))]);
		const check = checkCorrection({
			sheet: s,
			others: [],
			grades,
			fields,
			positions: ['ZID_GND'],
			now: NOW
		});
		expect(check.ok).toBe(false);
		expect(check.toFix.map((f) => f.message)).toEqual([
			'is below the minimum, so it needs a reason and a comment'
		]);
		expect(check.result).toBe('not-passed');
	});

	it('refuses a start in the future, a bad duration and a position not offered', () => {
		const s = sheet([line(1, point(3))]);
		const check = checkCorrection({
			sheet: s,
			others: [],
			fields: { ...fields, start: '2026-12-01T00:00:00Z', duration: 'x', position: 'NOPE' },
			positions: ['ZID_GND'],
			now: NOW
		});
		expect(check.problems.start).toBe("The start can't be in the future.");
		expect(check.problems.duration).toBe('Write it as hours and minutes, such as 1:30.');
		expect(check.toFix.map((f) => f.field)).toEqual(['position']);
	});

	it('judges the lesson against the others filed, without itself', () => {
		const s = sheet([line(1, point(2))]);
		const earlier = {
			id: 'earlier',
			planId: 'plan-1',
			startedAt: new Date('2026-11-01T15:00:00Z'),
			minimumPosition: 3,
			lines: [{ taskId: 't1', required: true, mark: point(4) }]
		};
		const check = checkCorrection({
			sheet: s,
			// Its own old self is among what is filed and must not count as earlier.
			others: [earlier],
			grades: correctionGrades([line(1, 'not-observed')]),
			fields,
			positions: ['ZID_GND'],
			now: NOW
		});
		expect(check.result).toBe('passed');
	});
});

describe('correctedLines', () => {
	it('keeps each line’s task and takes the new mark, a reason only below the minimum, and the comment', () => {
		const s = sheet([line(1, point(3)), line(2, point(3), false)]);
		const grades = {
			marks: { t1: { position: 1, number: 1, label: 'Not yet' }, t2: point(4) },
			reasons: { t1: 'skill' as const, t2: 'skill' as const },
			comments: { t1: 'Missed.' }
		};
		expect(correctedLines(s, grades)).toEqual([
			{
				...line(1, { position: 1, number: 1, label: 'Not yet' }),
				reason: 'skill',
				comment: 'Missed.'
			},
			{ ...line(2, { position: 4, number: 4, label: 'Sharp' }, false), reason: null }
		]);
	});
});
