import { describe, expect, it } from 'vitest';
import {
	examRefusal,
	mayClaimExam,
	mayExamine,
	mayRecordExam,
	type RosterTeacher
} from './examiners';
import { CANT_TELL, type TrainingShares } from './training-share';

// Made-up people: the student, and teachers on the roster.
const exam = {
	cid: '1000100',
	course: 'T-RC',
	teacher: 'SW',
	teacherCid: null as string | null
};
const examiner: RosterTeacher = {
	cid: '1000200',
	initials: 'JR',
	status: 'active',
	removedAt: null
};
const evaluates = (...codes: string[]) => new Map(codes.map((code) => [code, 'evaluator']));

/** Each teacher's lesson seconds, by CID: shares that are known. */
function known(seconds: Record<string, number>): TrainingShares {
	const byTeacher = new Map(Object.entries(seconds));
	const totalSeconds = [...byTeacher.values()].reduce((sum, s) => sum + s, 0);
	return { known: true, totalSeconds, byTeacher };
}

// The examiner gave 4 of 10 hours: exactly 40%. Or 41 of 100.
const atForty = known({ '1000200': 4 * 3600, '1000900': 6 * 3600 });
const overForty = known({ '1000200': 41 * 60, '1000900': 59 * 60 });

const candidate = (
	teacher: RosterTeacher,
	levels = evaluates('T-RC'),
	facts = exam,
	shares: TrainingShares = CANT_TELL
) => mayExamine(facts, { part: 'candidate', teacher, levels }, shares);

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

	it('takes the assigned teacher by CID or initials, whatever the case, when it can’t tell', async () => {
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

describe('mayExamine, by the 40% rule', () => {
	it('lets a teacher who gave exactly 40% examine', async () => {
		expect(await candidate(examiner, evaluates('T-RC'), exam, atForty)).toEqual({ ok: true });
	});

	it('refuses a teacher who gave more, with their share', async () => {
		expect(await candidate(examiner, evaluates('T-RC'), exam, overForty)).toEqual({
			ok: false,
			reason: 'over',
			percent: 41
		});
	});

	it('lets the assigned teacher examine when they gave 40% or less', async () => {
		const theirs = { ...exam, teacher: 'JR' };
		expect(await candidate(examiner, evaluates('T-RC'), theirs, atForty)).toEqual({ ok: true });
		expect(await candidate(examiner, evaluates('T-RC'), theirs, overForty)).toMatchObject({
			ok: false,
			reason: 'over'
		});
	});

	it('lets a teacher who gave none examine', async () => {
		const none = known({ '1000900': 3600 });
		expect(await candidate(examiner, evaluates('T-RC'), exam, none)).toEqual({ ok: true });
	});

	it('still asks the rest first: the qualification before the share', async () => {
		expect(await candidate(examiner, evaluates('S-GC'), exam, overForty)).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
	});
});

describe('mayExamine, for someone already on the card', () => {
	const on = (
		teacher: { cid: string; initials: string | null },
		facts = exam,
		shares: TrainingShares = CANT_TELL,
		levels = evaluates('T-RC')
	) => mayExamine(facts, { part: 'on-card', teacher, levels }, shares);

	it('needs the evaluator level on the course, as a claimant does', async () => {
		expect(await on(examiner, exam, CANT_TELL, new Map([['T-RC', 'teacher']]))).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
		expect(await on(examiner, exam, CANT_TELL, evaluates('S-GC'))).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
		expect(await on(examiner, exam, CANT_TELL, new Map())).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
	});

	it('takes a training admin’s allowance in place of the level, for that examiner only', async () => {
		const allowed = { ...exam, allowedExaminers: [{ cid: examiner.cid }] };
		expect(await on(examiner, allowed, CANT_TELL, new Map())).toEqual({ ok: true });
		const other = { cid: '1000300', initials: 'KL' };
		expect(await on(other, allowed, CANT_TELL, new Map())).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
	});

	it('judges the student and the share, not roster or leave', async () => {
		expect(await on({ cid: '1000900', initials: null })).toEqual({ ok: true });
		expect(await on({ cid: exam.cid, initials: 'JR' })).toEqual({
			ok: false,
			reason: 'is-student'
		});
		expect(await on(examiner, { ...exam, teacher: '1000200' })).toEqual({
			ok: false,
			reason: 'assigned-teacher'
		});
		expect(await on(examiner, exam, overForty)).toMatchObject({ ok: false, reason: 'over' });
	});
});

describe('mayExamine, for the assigned teacher alone', () => {
	it('does not ask about the student', async () => {
		const as = { part: 'teacher-only', teacher: { cid: exam.cid, initials: 'ZZ' } } as const;
		expect(await mayExamine(exam, as, CANT_TELL)).toEqual({ ok: true });
		expect(await mayExamine({ ...exam, teacher: 'zz' }, as, CANT_TELL)).toEqual({
			ok: false,
			reason: 'assigned-teacher'
		});
	});

	it('asks the share', async () => {
		const as = { part: 'teacher-only', teacher: examiner } as const;
		expect(await mayExamine(exam, as, atForty)).toEqual({ ok: true });
		expect(await mayExamine(exam, as, overForty)).toMatchObject({ ok: false, reason: 'over' });
	});
});

describe('mayClaimExam', () => {
	const waiting = {
		...exam,
		status: 'rating-exam',
		reInstructor: null as string | null,
		reInstructorCid: null as string | null
	};
	const claim = (
		request = waiting,
		teacher: RosterTeacher = examiner,
		levels = evaluates('T-RC'),
		shares: TrainingShares = CANT_TELL
	) => mayClaimExam(request, teacher, levels, shares);

	it('is for a candidate, when nobody has claimed it', async () => {
		expect(await claim()).toEqual({ ok: true });
	});

	it('is not offered once an examiner is on the card, or off the exam stage', async () => {
		expect(await claim({ ...waiting, reInstructor: 'HI' })).toEqual({
			ok: false,
			reason: 'not-theirs'
		});
		expect(await claim({ ...waiting, status: 'in-training' })).toEqual({
			ok: false,
			reason: 'not-theirs'
		});
	});

	// As before: leave is asked only of who is pinged, not of who sees or claims.
	it('does not ask about leave', async () => {
		const onLeave: RosterTeacher = { ...examiner, status: 'loa' };
		expect(await claim(waiting, onLeave)).toEqual({ ok: true });
		expect(
			await mayExamine(
				exam,
				{ part: 'claimant', teacher: onLeave, levels: evaluates('T-RC') },
				CANT_TELL
			)
		).toEqual({ ok: true });
	});

	it('still asks for the course, the student and the assigned teacher', async () => {
		expect(await claim(waiting, examiner, evaluates('S-GC'))).toMatchObject({ ok: false });
		expect(await claim({ ...waiting, teacher: 'JR' })).toMatchObject({ ok: false });
		expect(await claim({ ...waiting, cid: '1000200' })).toMatchObject({ ok: false });
	});

	it('asks the share', async () => {
		expect(await claim(waiting, examiner, evaluates('T-RC'), atForty)).toEqual({ ok: true });
		expect(await claim(waiting, examiner, evaluates('T-RC'), overForty)).toEqual({
			ok: false,
			reason: 'over',
			percent: 41
		});
		// Their own student, at 40%.
		expect(
			await claim({ ...waiting, teacher: 'JR' }, examiner, evaluates('T-RC'), atForty)
		).toEqual({ ok: true });
	});
});

describe('mayRecordExam', () => {
	const scheduled = {
		...exam,
		status: 'rating-exam',
		reInstructor: 'JR' as string | null,
		reInstructorCid: null as string | null
	};
	const record = (
		request = scheduled,
		teacher: { cid: string; initials: string | null } = examiner,
		shares: TrainingShares = CANT_TELL,
		levels = evaluates('T-RC')
	) => mayRecordExam(request, teacher, levels, shares);

	it('is for the examiner on the card', async () => {
		expect(await record()).toEqual({ ok: true });
		expect(await record({ ...scheduled, reInstructor: 'jr' })).toEqual({ ok: true });
		expect(await record({ ...scheduled, reInstructor: '1000200' })).toEqual({ ok: true });
	});

	it('goes by the CID the request holds, whatever pair the card shows', async () => {
		// Claimed by another teacher, on a card that shows this teacher's pair.
		expect(await record({ ...scheduled, reInstructorCid: '1000300' })).toEqual({
			ok: false,
			reason: 'not-theirs'
		});
		// Their own claim, after they changed their initials.
		expect(await record({ ...scheduled, reInstructor: 'HI', reInstructorCid: '1000200' })).toEqual({
			ok: true
		});
		// The student's teacher, by the held CID, when the shares can't be told.
		expect(await record({ ...scheduled, teacherCid: '1000200' })).toEqual({
			ok: false,
			reason: 'assigned-teacher'
		});
		expect(await record({ ...scheduled, teacher: 'JR', teacherCid: '1000300' })).toEqual({
			ok: true
		});
	});

	it('needs the evaluator level on the course, unless a training admin allowed them', async () => {
		const teaches = new Map([['T-RC', 'teacher']]);
		expect(await record(scheduled, examiner, CANT_TELL, teaches)).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
		const allowed = { ...scheduled, allowedExaminers: [{ cid: examiner.cid }] };
		expect(await record(allowed, examiner, CANT_TELL, teaches)).toEqual({ ok: true });
		// Not theirs comes first: the level is asked only of the examiner.
		expect(
			await record({ ...scheduled, reInstructor: 'HI' }, examiner, CANT_TELL, teaches)
		).toEqual({ ok: false, reason: 'not-theirs' });
	});

	it('is not for anyone else, or before an examiner is set', async () => {
		for (const reInstructor of ['HI', null, 'VATUSA']) {
			expect(await record({ ...scheduled, reInstructor })).toEqual({
				ok: false,
				reason: 'not-theirs'
			});
		}
	});

	// Even when staff put the teacher on the card as examiner by hand.
	it('is never for the assigned teacher, when it can’t tell, or the student', async () => {
		expect(await record({ ...scheduled, teacher: 'JR' })).toMatchObject({ ok: false });
		expect(await record({ ...scheduled, teacher: '1000200' })).toMatchObject({ ok: false });
		expect(await record({ ...scheduled, cid: '1000200' })).toMatchObject({ ok: false });
	});

	it('is not offered off the exam stage', async () => {
		expect(await record({ ...scheduled, status: 'in-training' })).toMatchObject({ ok: false });
	});

	// Left alone: a teacher on leave who is the card's examiner still records it.
	it('does not ask about leave', async () => {
		expect(await record(scheduled, { ...examiner, status: 'loa' } as RosterTeacher)).toEqual({
			ok: true
		});
	});

	it('asks the share', async () => {
		expect(await record(scheduled, examiner, atForty)).toEqual({ ok: true });
		expect(await record({ ...scheduled, teacher: 'JR' }, examiner, atForty)).toEqual({ ok: true });
		expect(await record(scheduled, examiner, overForty)).toEqual({
			ok: false,
			reason: 'over',
			percent: 41
		});
	});
});

// A training admin's allowance (decisions/0049): the one place the rule says yes over 40%.
describe('mayExamine, for a teacher a training admin allowed', () => {
	const allowed = (cid = examiner.cid) => ({
		...exam,
		allowedExaminers: [{ cid, by: '1000900', at: 1_700_000_000_000 }]
	});

	it('passes whatever their share, as a candidate, claimant, on the card and teacher-only', async () => {
		const facts = allowed();
		const levels = evaluates('T-RC');
		for (const as of [
			{ part: 'candidate', teacher: examiner, levels },
			{ part: 'claimant', teacher: examiner, levels },
			{ part: 'on-card', teacher: examiner, levels },
			{ part: 'teacher-only', teacher: examiner }
		] as const) {
			expect(await mayExamine(facts, as, overForty)).toEqual({ ok: true });
		}
	});

	it('passes the assigned teacher when it can’t tell, and over 40%', async () => {
		const facts = { ...allowed(), teacher: 'JR' };
		expect(await candidate(examiner, evaluates('T-RC'), facts, CANT_TELL)).toEqual({ ok: true });
		expect(await candidate(examiner, evaluates('T-RC'), facts, overForty)).toEqual({ ok: true });
	});

	it('allows only the teacher named: another over 40% is still refused', async () => {
		const other = { ...examiner, cid: '1000300', initials: 'KL' };
		const shares = known({ '1000300': 60 * 60, '1000900': 40 * 60 });
		expect(await candidate(other, evaluates('T-RC'), allowed(), shares)).toMatchObject({
			ok: false,
			reason: 'over'
		});
	});

	it('still asks the rest: the course, the student, the roster and leave', async () => {
		const facts = allowed();
		expect(await candidate(examiner, evaluates('S-GC'), facts, overForty)).toEqual({
			ok: false,
			reason: 'not-qualified'
		});
		expect(
			await candidate({ ...examiner, cid: exam.cid }, evaluates('T-RC'), allowed(exam.cid))
		).toEqual({
			ok: false,
			reason: 'is-student'
		});
		const left = { ...examiner, removedAt: new Date('2026-09-01T00:00:00Z') };
		expect(await candidate(left, evaluates('T-RC'), facts, overForty)).toEqual({
			ok: false,
			reason: 'off-roster'
		});
		expect(await candidate({ ...examiner, status: 'loa' }, evaluates('T-RC'), facts)).toEqual({
			ok: false,
			reason: 'on-leave'
		});
	});

	it('reaches claiming and recording the result', async () => {
		const waiting = {
			...allowed(),
			status: 'rating-exam',
			reInstructor: null as string | null,
			reInstructorCid: null
		};
		expect(await mayClaimExam(waiting, examiner, evaluates('T-RC'), overForty)).toEqual({
			ok: true
		});
		const scheduled = { ...waiting, reInstructor: 'JR' as string | null };
		expect(await mayRecordExam(scheduled, examiner, evaluates('T-RC'), overForty)).toEqual({
			ok: true
		});
	});
});

describe('examRefusal', () => {
	it('says the share of a teacher over 40%, rounded', async () => {
		expect(examRefusal({ ok: false, reason: 'over', percent: 66.6 })).toBe(
			"You gave 67% of their training, so you can't examine."
		);
		expect(examRefusal({ ok: false, reason: 'over', percent: 40.4 })).toBe(
			"You gave more than 40% of their training, so you can't examine."
		);
	});

	it('says nothing for any other answer', async () => {
		expect(examRefusal({ ok: true })).toBeNull();
		expect(examRefusal({ ok: false, reason: 'assigned-teacher' })).toBeNull();
		expect(examRefusal({ ok: false, reason: 'not-theirs' })).toBeNull();
	});
});
