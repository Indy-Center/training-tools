import { describe, expect, it } from 'vitest';
import {
	allowedLevels,
	canEvaluate,
	downgradeFor,
	hasEvaluation,
	isAssignedTo,
	automaticLevel,
	jiraOptionValue,
	levelProblem,
	normalizeInitials,
	qualificationsExpired,
	QUALIFICATION_CREDENTIALS,
	slotSummary,
	slotsTone,
	teachRefusal,
	teacherRolesFrom,
	validateTeacherProfile
} from './teachers';

const S2 = 3;
const S3 = 4;
const C1 = 5;
const I1 = 8;

const instructor = { roles: ['INS'], rating: I1 };
const s3Mentor = { roles: ['MTR'], rating: S3 };
const s2Mentor = { roles: ['MTR'], rating: S2 };

describe('teacherRolesFrom', () => {
	it('takes INS and MTR held at ZID', () => {
		expect(
			teacherRolesFrom([
				{ facility: 'ZID', role: 'MTR' },
				{ facility: 'ZID', role: 'INS' }
			])
		).toEqual(['INS', 'MTR']);
	});

	// Visitors routinely hold INS or MTR at their home facility.
	it('ignores the same roles at other facilities', () => {
		expect(
			teacherRolesFrom([
				{ facility: 'ZAN', role: 'INS' },
				{ facility: 'ZTL', role: 'MTR' }
			])
		).toEqual([]);
	});

	it('ignores other ZID roles', () => {
		expect(
			teacherRolesFrom([
				{ facility: 'ZID', role: 'FE' },
				{ facility: 'ZID', role: 'TA' },
				{ facility: 'ZID', role: 'EC' }
			])
		).toEqual([]);
	});

	it('survives a missing role list', () => {
		expect(teacherRolesFrom(undefined)).toEqual([]);
		expect(teacherRolesFrom(null)).toEqual([]);
	});
});

describe('evaluations', () => {
	it('exist for the four rating-exam courses only', () => {
		expect(['S-GC', 'A-LC', 'T-RC', 'E-RC'].every(hasEvaluation)).toBe(true);
		expect(hasEvaluation('A-GC')).toBe(false);
		expect(hasEvaluation('S-LC')).toBe(false);
		expect(hasEvaluation('T2-CTR')).toBe(false);
	});

	it('are automatic for instructors on every course that has one', () => {
		expect(automaticLevel('E-RC', instructor)).toBe('evaluator');
		expect(automaticLevel('S-GC', instructor)).toBe('evaluator');
		expect(automaticLevel('S-GC', s3Mentor)).toBeNull();
	});

	it('let an S3+ mentor evaluate S-GC, but nothing else', () => {
		expect(canEvaluate('S-GC', s3Mentor)).toBe(true);
		expect(canEvaluate('S-GC', { roles: ['MTR'], rating: C1 })).toBe(true);
		expect(canEvaluate('A-LC', s3Mentor)).toBe(false);
		expect(canEvaluate('E-RC', s3Mentor)).toBe(false);
	});

	it('are never open to an S2 mentor', () => {
		expect(canEvaluate('S-GC', s2Mentor)).toBe(false);
	});

	it('are never offered on a course without one, even to instructors', () => {
		expect(canEvaluate('S-LC', instructor)).toBe(false);
		expect(allowedLevels('T2-CTR', instructor)).toEqual(['training', 'teacher']);
	});
});

describe('automaticLevel', () => {
	// Instructors teach everything, and evaluate whatever has an evaluation.
	it('makes an instructor teacher on every course and endorsement without an evaluation', () => {
		expect(automaticLevel('A-GC', instructor)).toBe('teacher');
		expect(automaticLevel('S-LC', instructor)).toBe('teacher');
		expect(automaticLevel('T2-CTR', instructor)).toBe('teacher');
	});

	it('covers every credential in the qualification grid for an instructor', () => {
		for (const credential of QUALIFICATION_CREDENTIALS) {
			expect(automaticLevel(credential.code, instructor)).not.toBeNull();
		}
	});

	it('gives mentors nothing automatically', () => {
		for (const credential of QUALIFICATION_CREDENTIALS) {
			expect(automaticLevel(credential.code, s3Mentor)).toBeNull();
			expect(automaticLevel(credential.code, s2Mentor)).toBeNull();
		}
	});

	it('gives nothing for a code that is not in the catalogue', () => {
		expect(automaticLevel('APP-SOLO', instructor)).toBeNull();
	});
});

describe('levelProblem', () => {
	it('accepts any non-evaluator level on any course', () => {
		expect(levelProblem('A-GC', 'training', s2Mentor)).toBeNull();
		expect(levelProblem('S-LC', 'teacher', s2Mentor)).toBeNull();
		expect(levelProblem('T2-CTR', null, s2Mentor)).toBeNull();
	});

	it('rejects evaluator where the rules do not allow it', () => {
		expect(levelProblem('S-GC', 'evaluator', s2Mentor)).toMatch(/instructors/i);
		expect(levelProblem('E-RC', 'evaluator', s3Mentor)).toMatch(/instructors/i);
		expect(levelProblem('S-LC', 'evaluator', s3Mentor)).toMatch(/no evaluation/);
	});

	it('accepts a manual S-GC evaluator for an S3 mentor', () => {
		expect(levelProblem('S-GC', 'evaluator', s3Mentor)).toBeNull();
	});

	// The sync would put it straight back, so the form must not pretend.
	it('refuses to lower an instructor below evaluator on an evaluated course', () => {
		expect(levelProblem('T-RC', 'teacher', instructor)).toMatch(/automatically/);
		expect(levelProblem('T-RC', null, instructor)).toMatch(/automatically/);
	});

	it('refuses to lower an instructor below teacher anywhere else', () => {
		expect(levelProblem('A-GC', 'training', instructor)).toMatch(/teach A-GC automatically/);
		expect(levelProblem('S-LC', null, instructor)).toMatch(/teach S-LC automatically/);
		expect(levelProblem('A-GC', 'teacher', instructor)).toBeNull();
	});

	it('rejects a code that is not in the catalogue', () => {
		expect(levelProblem('APP-SOLO', 'teacher', instructor)).toMatch(/not a course/);
	});
});

describe('downgradeFor', () => {
	it('lowers an evaluator who no longer qualifies to teacher', () => {
		// Lost INS, still a mentor, rated S3: only S-GC survives.
		expect(downgradeFor('E-RC', 'evaluator', s3Mentor)).toBe('teacher');
		expect(downgradeFor('S-GC', 'evaluator', s3Mentor)).toBeNull();
		// A mentor whose rating is below S3 loses S-GC too.
		expect(downgradeFor('S-GC', 'evaluator', s2Mentor)).toBe('teacher');
	});

	it('leaves every other level alone', () => {
		expect(downgradeFor('E-RC', 'teacher', s2Mentor)).toBeNull();
		expect(downgradeFor('E-RC', 'training', s2Mentor)).toBeNull();
		expect(downgradeFor('E-RC', 'evaluator', instructor)).toBeNull();
	});
});

describe('qualificationsExpired', () => {
	const now = new Date('2026-09-30T12:00:00Z');

	it('never expires someone still on the roster', () => {
		expect(qualificationsExpired(null, now)).toBe(false);
	});

	it('keeps them for six months after leaving', () => {
		expect(qualificationsExpired(new Date('2026-04-01T00:00:00Z'), now)).toBe(false);
	});

	it('expires them after more than six months off the roster', () => {
		expect(qualificationsExpired(new Date('2026-03-29T00:00:00Z'), now)).toBe(true);
	});
});

describe('slotSummary', () => {
	it('counts open slots for an active teacher', () => {
		expect(slotSummary({ status: 'active', studentSlots: 3, inTraining: 1 })).toEqual({
			total: 3,
			used: 1,
			available: 2
		});
	});

	// Over-assigned happens on the board; a negative count helps nobody.
	it('never reports negative availability', () => {
		expect(slotSummary({ status: 'active', studentSlots: 1, inTraining: 3 }).available).toBe(0);
	});

	// LOA keeps the number visible — they are showing they are ready to come
	// back — but none of it is open.
	it('keeps the total on LOA but counts nothing as available', () => {
		expect(slotSummary({ status: 'loa', studentSlots: 4, inTraining: 0 })).toEqual({
			total: 4,
			used: 0,
			available: 0
		});
	});

	it('has no availability when no total was set', () => {
		expect(slotSummary({ status: 'active', studentSlots: null, inTraining: 1 })).toEqual({
			total: null,
			used: 1,
			available: null
		});
	});
});

describe('slotsTone', () => {
	it('has room while fewer students are in training than slots set', () => {
		expect(slotsTone({ total: 3, used: 1 }, 'active')).toBe('room');
	});

	it('is full with exactly as many students as slots', () => {
		expect(slotsTone({ total: 2, used: 2 }, 'active')).toBe('full');
	});

	it('is over with more students than slots', () => {
		expect(slotsTone({ total: 1, used: 3 }, 'active')).toBe('over');
	});

	it('is unset when the teacher has not said how many they take', () => {
		expect(slotsTone({ total: null, used: 0 }, 'active')).toBe('unset');
		expect(slotsTone({ total: null, used: 2 }, 'active')).toBe('unset');
	});

	// Their slots stay visible on LOA, but none of them are open.
	it('is closed on LOA, however many students they have', () => {
		expect(slotsTone({ total: 3, used: 0 }, 'loa')).toBe('closed');
		expect(slotsTone({ total: 2, used: 2 }, 'loa')).toBe('closed');
		expect(slotsTone({ total: 1, used: 2 }, 'loa')).toBe('closed');
	});

	// Today's page greyed this out; it is the teacher with the most room.
	it('has room with no students and slots set', () => {
		expect(slotsTone({ total: 2, used: 0 }, 'active')).toBe('room');
	});
});

describe('initials and Jira values', () => {
	it('normalises two letters to upper case', () => {
		expect(normalizeInitials(' sc ')).toBe('SC');
	});

	it('rejects anything that is not two letters', () => {
		expect(normalizeInitials('S')).toBeNull();
		expect(normalizeInitials('SCX')).toBeNull();
		expect(normalizeInitials('S1')).toBeNull();
		expect(normalizeInitials('')).toBeNull();
		expect(normalizeInitials(null)).toBeNull();
	});

	it('uses initials in the dropdown, or the CID until there are some', () => {
		expect(jiraOptionValue({ cid: '1530662', initials: 'SC' })).toBe('SC');
		expect(jiraOptionValue({ cid: '1530662', initials: null })).toBe('1530662');
	});
});

describe('isAssignedTo', () => {
	const teacher = { cid: '1530662', initials: 'SC' };

	it('matches on initials, case-insensitively', () => {
		expect(isAssignedTo('SC', teacher)).toBe(true);
		expect(isAssignedTo('sc', teacher)).toBe(true);
	});

	// Students assigned before initials existed were assigned by CID.
	it('also matches the CID', () => {
		expect(isAssignedTo('1530662', teacher)).toBe(true);
	});

	it('does not match someone else or nobody', () => {
		expect(isAssignedTo('SW', teacher)).toBe(false);
		expect(isAssignedTo(null, teacher)).toBe(false);
		expect(isAssignedTo('1530662', { cid: '1', initials: null })).toBe(false);
	});
});

describe('teachRefusal', () => {
	// Made-up people.
	const student = { cid: '2000100', course: 'T-RC' };
	const teacher = { cid: '2000001', status: 'active', removedAt: null };
	const teaches = (level: string) => new Map([['T-RC', level]]);

	it('lets an active teacher on the roster teach a course they teach or evaluate', () => {
		expect(teachRefusal(student, teacher, teaches('teacher'))).toBeNull();
		expect(teachRefusal(student, teacher, teaches('evaluator'))).toBeNull();
	});

	it('says why not, one reason each', () => {
		expect(teachRefusal(student, { ...teacher, status: 'loa' }, teaches('teacher'))).toBe(
			'unavailable'
		);
		expect(
			teachRefusal(
				student,
				{ ...teacher, removedAt: new Date('2026-10-01T00:00:00Z') },
				teaches('teacher')
			)
		).toBe('unavailable');
		expect(teachRefusal({ ...student, cid: teacher.cid }, teacher, teaches('teacher'))).toBe(
			'self'
		);
		expect(teachRefusal(student, teacher, teaches('observer'))).toBe('not-qualified');
		expect(teachRefusal(student, teacher, new Map([['S-GC', 'teacher']]))).toBe('not-qualified');
	});

	it('lets any teacher take Custom Training', () => {
		expect(teachRefusal({ ...student, course: 'CUSTOM' }, teacher, new Map())).toBeNull();
	});
});

describe('validateTeacherProfile', () => {
	it('accepts availability and a whole number of slots', () => {
		expect(validateTeacherProfile({ availability: ' Weeknights ', studentSlots: '3' })).toEqual({
			ok: true,
			values: { availability: 'Weeknights', studentSlots: 3, studentMessage: null }
		});
	});

	// Blank is "not set", which is different from zero open slots.
	it('treats blanks as not set', () => {
		expect(validateTeacherProfile({ availability: '', studentSlots: '' })).toEqual({
			ok: true,
			values: { availability: null, studentSlots: null, studentMessage: null }
		});
	});

	it('accepts zero slots', () => {
		expect(validateTeacherProfile({ studentSlots: '0' })).toMatchObject({
			ok: true,
			values: { studentSlots: 0 }
		});
	});

	it('rejects fractions, negatives and nonsense', () => {
		for (const value of ['1.5', '-1', 'two', '21']) {
			expect(validateTeacherProfile({ studentSlots: value }).ok).toBe(false);
		}
	});

	it('takes a message to students, trimmed, up to its limit', () => {
		expect(
			validateTeacherProfile({ studentMessage: ' Book at https://example.com ' })
		).toMatchObject({ ok: true, values: { studentMessage: 'Book at https://example.com' } });
		expect(validateTeacherProfile({ studentMessage: 'x'.repeat(501) })).toMatchObject({
			ok: false,
			errors: { studentMessage: 'Keep this under 500 characters.' }
		});
	});

	it('rejects availability over the limit', () => {
		expect(validateTeacherProfile({ availability: 'x'.repeat(1001) }).ok).toBe(false);
	});
});
