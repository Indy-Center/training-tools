import { describe, expect, it } from 'vitest';
import type { Gradesheet, GradesheetLine, MetEarlierLine } from '$lib/db/schema/gradesheets';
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

const line = (n: number, mark: GradesheetLine['mark'], required = true): GradesheetLine => ({
	taskId: `t${n}`,
	number: `1.${n}`,
	name: `Made-up task ${n}`,
	required,
	mark,
	reason: null,
	comment: ''
});

/** A repeat's hidden line: a required task left to the earlier gradesheet that met it. */
const hidden = (n: number, metBy: string): MetEarlierLine => ({
	taskId: `t${n}`,
	number: `1.${n}`,
	name: `Made-up task ${n}`,
	required: true,
	mark: null,
	metBy
});

/** An earlier lesson on the same plan, as passing reads it. */
const earlierLesson = (id: string, day: number, marks: Record<string, GradesheetLine['mark']>) => ({
	id,
	planId: 'plan-1',
	startedAt: new Date(Date.UTC(2026, 10, day, 15)),
	minimumPosition: 3,
	lines: Object.entries(marks).map(([taskId, mark]) => ({ taskId, required: true, mark }))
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
			passes: {},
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
			passes: {},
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
			passes: {},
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
			passes: {},
			grades: correctionGrades([line(1, 'not-observed')]),
			fields,
			positions: ['ZID_GND'],
			now: NOW
		});
		expect(check.result).toBe('passed');
	});

	it('judges it with the request’s passes, as saving does', () => {
		const s = sheet([line(1, point(3))]);
		const below = {
			marks: { t1: point(1) },
			reasons: { t1: 'skill' as const },
			comments: { t1: 'Made-up miss.' }
		};
		// The pass is kept by a lesson the rule alone no longer gives it to.
		const earning = earlierLesson('earning', 5, { t1: 'not-observed' });
		const asFiled = { ...earlierLesson('sheet-1', 10, { t1: point(3) }) };
		const run = (passes: Record<string, string>, others = [earning]) =>
			checkCorrection({
				sheet: s,
				others,
				passes,
				grades: below,
				fields,
				positions: ['ZID_GND'],
				now: NOW
			}).result;
		expect(run({})).toBe('not-passed');
		expect(run({ 'plan-1': 'earning' })).toBe('neutral');
		// A pass this lesson earned is judged again, so it can't make the lesson neutral.
		expect(run({ 'plan-1': 'sheet-1' }, [earning, asFiled])).toBe('not-passed');
	});

	describe('on a repeat with a hidden line', () => {
		const repeat = sheet([hidden(1, 'earlier'), line(2, point(3))]);
		const check = (others: Parameters<typeof checkCorrection>[0]['others']) =>
			checkCorrection({
				sheet: repeat,
				others,
				passes: {},
				fields,
				positions: ['ZID_GND'],
				now: NOW
			});

		it('starts from no grade on it, and reads none for it from the form', () => {
			expect(correctionGrades(repeat.lines).marks).toEqual({ t2: point(3) });
			const form = new FormData();
			form.set('mark-t1', '4');
			form.set('mark-t2', '4');
			expect(gradesFromForm(repeat, form).marks).toEqual({ t2: point(4) });
		});

		it('passes while the earlier lesson still meets its task', () => {
			const met = check([earlierLesson('earlier', 1, { t1: point(3), t2: point(1) })]);
			expect(met).toMatchObject({ ok: true, result: 'passed', outstanding: 0 });
			expect(met.lesson.lines).toEqual([
				{ taskId: 't2', required: true, mark: point(3) },
				{ taskId: 't1', required: true, mark: null }
			]);
		});

		it('is incomplete, with nothing to fix, once no earlier lesson meets its task', () => {
			expect(check([])).toMatchObject({
				ok: true,
				toFix: [],
				result: 'incomplete',
				outstanding: 1
			});
			const lowered = check([earlierLesson('earlier', 1, { t1: point(2), t2: point(1) })]);
			expect(lowered).toMatchObject({ ok: true, toFix: [], result: 'incomplete', outstanding: 1 });
		});

		it('is not passed with a grade below the minimum, whatever its hidden line', () => {
			const low = checkCorrection({
				sheet: repeat,
				others: [],
				passes: {},
				grades: {
					marks: { t2: point(1) },
					reasons: { t2: 'skill' },
					comments: { t2: 'Missed the made-up readback.' }
				},
				fields,
				positions: ['ZID_GND'],
				now: NOW
			});
			expect(low).toMatchObject({ ok: true, result: 'not-passed', outstanding: 2 });
		});
	});
});

describe('correctedLines', () => {
	it('keeps a hidden line in its place, naming the gradesheet that meets its task now', () => {
		const s = sheet([hidden(1, 'earlier'), line(2, point(3))]);
		const grades = { marks: { t2: point(4) }, reasons: {}, comments: {} };
		expect(correctedLines(s, grades, { repeat: true, metBefore: [] }, { t1: 'another' })).toEqual([
			hidden(1, 'another'),
			line(2, point(4))
		]);
	});

	it('makes a hidden line whose task none meets any more a not observed line, in its place', () => {
		const s = sheet([hidden(1, 'earlier'), line(2, point(3))]);
		const grades = { marks: { t2: point(4) }, reasons: {}, comments: {} };
		expect(correctedLines(s, grades)).toEqual([line(1, 'not-observed'), line(2, point(4))]);
	});

	it('makes a hidden line of a required task blanked because an earlier lesson meets it', () => {
		const s = sheet([line(1, point(3)), line(2, point(3))]);
		const grades = { marks: { t2: point(3) }, reasons: {}, comments: {} };
		expect(
			correctedLines(s, grades, { repeat: true, metBefore: ['t1'] }, { t1: 'earlier' })
		).toEqual([hidden(1, 'earlier'), line(2, point(3))]);
	});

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
