import { describe, expect, it } from 'vitest';
import { mayClaimExam, mayExamine, mayRecordExam, type RosterTeacher } from './examiners';

// Made-up people: the student, and teachers on the roster.
const exam = { cid: '1000100', course: 'T-RC', teacher: 'SW' };
const examiner: RosterTeacher = {
	cid: '1000200',
	initials: 'JR',
	status: 'active',
	removedAt: null
};
const evaluates = (...codes: string[]) => new Map(codes.map((code) => [code, 'evaluator']));

const candidate = (teacher: RosterTeacher, levels = evaluates('T-RC'), facts = exam) =>
	mayExamine(facts, { part: 'candidate', teacher, levels });

describe('mayExamine, as a candidate', () => {
	it('is for an active teacher on the roster who evaluates the course', async () => {
		expect(await candidate(examiner)).toEqual({ ok: true });
	});

	it('says why not, one reason each', async () => {
		const left = { ...examiner, removedAt: new Date('2026-09-01T00:00:00Z') };
		expect(await candidate(left)).toEqual({ ok: false, reason: 'off-roster' });
		expect(await candidate({ ...examiner, status: 'loa' })).toEqual({
			ok: false,
			reason: 'on-leave'
		});
		expect(await candidate({ ...examiner, cid: exam.cid })).toEqual({
			ok: false,
			reason: 'is-student'
		});
		expect(await candidate(examiner, evaluates('S-GC'))).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
		expect(await candidate(examiner, new Map([['T-RC', 'teacher']]))).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
		expect(await candidate(examiner, evaluates('T-RC'), { ...exam, teacher: 'JR' })).toEqual({
			ok: false,
			reason: 'assigned-teacher'
		});
	});

	it('takes the assigned teacher by CID or initials, whatever the case', async () => {
		for (const teacher of ['JR', 'jr ', '1000200']) {
			expect(await candidate(examiner, evaluates('T-RC'), { ...exam, teacher })).toMatchObject({
				ok: false,
				reason: 'assigned-teacher'
			});
		}
	});

	// Custom Training has no qualification of its own.
	it('lets anyone who evaluates any course examine Custom Training', async () => {
		const custom = { ...exam, course: 'CUSTOM' };
		expect(await candidate(examiner, evaluates('S-GC'), custom)).toEqual({ ok: true });
		expect(await candidate(examiner, new Map([['S-GC', 'teacher']]), custom)).toMatchObject({
			ok: false
		});
		expect(await candidate(examiner, new Map(), custom)).toMatchObject({ ok: false });
		expect(await candidate(examiner, evaluates('S-GC'), { ...custom, teacher: 'JR' })).toEqual({
			ok: false,
			reason: 'assigned-teacher'
		});
	});
});

describe('mayExamine, for someone already on the card', () => {
	const on = (teacher: { cid: string; initials: string | null }, facts = exam) =>
		mayExamine(facts, { part: 'on-card', teacher });

	it('judges only the student and the assigned teacher, not roster, leave or levels', async () => {
		expect(await on({ cid: '1000900', initials: null })).toEqual({ ok: true });
		expect(await on({ cid: exam.cid, initials: 'JR' })).toEqual({
			ok: false,
			reason: 'is-student'
		});
		expect(await on(examiner, { ...exam, teacher: '1000200' })).toEqual({
			ok: false,
			reason: 'assigned-teacher'
		});
	});
});

describe('mayExamine, for the assigned teacher alone', () => {
	it('does not ask about the student', async () => {
		const as = { part: 'teacher-only', teacher: { cid: exam.cid, initials: 'ZZ' } } as const;
		expect(await mayExamine(exam, as)).toEqual({ ok: true });
		expect(await mayExamine({ ...exam, teacher: 'zz' }, as)).toEqual({
			ok: false,
			reason: 'assigned-teacher'
		});
	});
});

describe('mayClaimExam', () => {
	const waiting = { ...exam, status: 'rating-exam', reInstructor: null as string | null };

	it('is for a candidate, when nobody has claimed it', async () => {
		expect(await mayClaimExam(waiting, examiner, evaluates('T-RC'))).toBe(true);
	});

	it('is not offered once an examiner is on the card, or off the exam stage', async () => {
		expect(
			await mayClaimExam({ ...waiting, reInstructor: 'HI' }, examiner, evaluates('T-RC'))
		).toBe(false);
		expect(
			await mayClaimExam({ ...waiting, status: 'in-training' }, examiner, evaluates('T-RC'))
		).toBe(false);
	});

	// As before: leave is asked only of who is pinged, not of who sees or claims.
	it('does not ask about leave', async () => {
		const onLeave: RosterTeacher = { ...examiner, status: 'loa' };
		expect(await mayClaimExam(waiting, onLeave, evaluates('T-RC'))).toBe(true);
		expect(
			await mayExamine(exam, { part: 'claimant', teacher: onLeave, levels: evaluates('T-RC') })
		).toEqual({ ok: true });
	});

	it('still asks for the course, the student and the assigned teacher', async () => {
		expect(await mayClaimExam(waiting, examiner, evaluates('S-GC'))).toBe(false);
		expect(await mayClaimExam({ ...waiting, teacher: 'JR' }, examiner, evaluates('T-RC'))).toBe(
			false
		);
		expect(await mayClaimExam({ ...waiting, cid: '1000200' }, examiner, evaluates('T-RC'))).toBe(
			false
		);
	});
});

describe('mayRecordExam', () => {
	const scheduled = { ...exam, status: 'rating-exam', reInstructor: 'JR' as string | null };

	it('is for the examiner on the card', async () => {
		expect(await mayRecordExam(scheduled, examiner)).toBe(true);
		expect(await mayRecordExam({ ...scheduled, reInstructor: 'jr' }, examiner)).toBe(true);
		expect(await mayRecordExam({ ...scheduled, reInstructor: '1000200' }, examiner)).toBe(true);
	});

	it('is not for anyone else, or before an examiner is set', async () => {
		expect(await mayRecordExam({ ...scheduled, reInstructor: 'HI' }, examiner)).toBe(false);
		expect(await mayRecordExam({ ...scheduled, reInstructor: null }, examiner)).toBe(false);
		expect(await mayRecordExam({ ...scheduled, reInstructor: 'VATUSA' }, examiner)).toBe(false);
	});

	// Even when staff put the teacher on the card as examiner by hand.
	it('is never for the assigned teacher or the student', async () => {
		expect(await mayRecordExam({ ...scheduled, teacher: 'JR' }, examiner)).toBe(false);
		expect(await mayRecordExam({ ...scheduled, teacher: '1000200' }, examiner)).toBe(false);
		expect(await mayRecordExam({ ...scheduled, cid: '1000200' }, examiner)).toBe(false);
	});

	it('is not offered off the exam stage', async () => {
		expect(await mayRecordExam({ ...scheduled, status: 'in-training' }, examiner)).toBe(false);
	});

	// Left alone: a teacher on leave who is the card's examiner still records it.
	it('does not ask about leave', async () => {
		expect(await mayRecordExam(scheduled, { ...examiner, status: 'loa' } as RosterTeacher)).toBe(
			true
		);
	});
});
