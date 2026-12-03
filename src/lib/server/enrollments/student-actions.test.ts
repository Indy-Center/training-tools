import { describe, expect, it } from 'vitest';
import {
	examListed,
	reportRole,
	teacherOffers,
	teachesAnother,
	type ActingTeacher,
	type Standing,
	type StudentRequest
} from './student-actions';
import type { QualificationLevel } from '$lib/teachers';

// Made-up people: a student, their assigned teacher, a teacher covering, an
// evaluator on the course.
const owner: ActingTeacher = { cid: '3000001', initials: 'OW', status: 'active', removedAt: null };
const cover: ActingTeacher = { cid: '3000002', initials: 'CV', status: 'active', removedAt: null };
const examiner: ActingTeacher = {
	cid: '3000003',
	initials: 'EX',
	status: 'active',
	removedAt: null
};

const request: StudentRequest = {
	id: 'req-sa-1',
	cid: '3000100',
	course: 'T-RC',
	status: 'in-training',
	teacher: 'OW',
	reInstructor: null,
	editionId: 'edition-sa-1',
	gradesheetsEndedOn: null,
	withdrawnAt: null
};
const atExam: StudentRequest = { ...request, status: 'rating-exam' };
const noSheets: StudentRequest = { ...request, editionId: null };

const levels = (level: QualificationLevel | null) =>
	new Map<string, QualificationLevel>(level ? [['T-RC', level]] : []);
const teaches = levels('teacher');
const evaluates = levels('evaluator');

const nothing = {
	teach: false,
	resume: null,
	changeNext: false,
	report: false,
	completeTraining: null,
	claim: false,
	result: false,
	evaluation: false
};

/** Where the student stands: every lesson plan passed, or still one to go with TWR-2 next. */
const done: Standing = { courseEnds: true, next: null };
const midway: Standing = { courseEnds: false, next: 'TWR-2' };

describe('teacherOffers', () => {
	it('offers the assigned teacher Teach, Change next lesson and the report midway', async () => {
		expect(await teacherOffers(request, owner, teaches, null, midway)).toEqual({
			...nothing,
			teach: true,
			changeNext: true,
			report: true
		});
	});

	it('offers the assigned teacher Mark training complete once the rule is met, and no next to change', async () => {
		expect(await teacherOffers(request, owner, teaches, null, done)).toEqual({
			...nothing,
			teach: true,
			report: true,
			completeTraining: ['rating-exam']
		});
	});

	it('offers neither Change next lesson nor Mark training complete where the standing is unread', async () => {
		expect(await teacherOffers(request, owner, teaches)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('offers a teacher covering neither, whatever the standing', async () => {
		expect(await teacherOffers(request, cover, teaches, null, midway)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
		expect(await teacherOffers(request, cover, teaches, null, done)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('offers no Change next lesson past In Training', async () => {
		expect(await teacherOffers(atExam, owner, teaches, null, midway)).toMatchObject({
			changeNext: false
		});
		const catp: StudentRequest = { ...request, status: 'needs-catp' };
		expect(await teacherOffers(catp, owner, teaches, null, midway)).toMatchObject({
			changeNext: false
		});
	});

	it('offers Resume in place of Teach while they have a draft for the student', async () => {
		const draft = { id: 'draft-sa-1', planCode: 'TWR-2' };
		expect(await teacherOffers(request, owner, teaches, draft)).toMatchObject({
			teach: false,
			resume: { id: 'draft-sa-1', code: 'TWR-2' }
		});
		// Whatever has changed since, the draft is theirs to resume.
		expect(
			await teacherOffers({ ...request, status: 'needs-catp' }, cover, levels(null), draft)
		).toMatchObject({ teach: false, resume: { id: 'draft-sa-1', code: 'TWR-2' } });
	});

	it('offers a teacher covering Teach and the report: the end is the assigned teacher’s', async () => {
		expect(await teacherOffers(request, cover, teaches)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('offers nothing to a teacher who may not teach the course, is on LOA, or is the student', async () => {
		expect(await teacherOffers(request, cover, levels(null))).toEqual(nothing);
		expect(await teacherOffers(request, cover, levels('observer' as QualificationLevel))).toEqual(
			nothing
		);
		expect(await teacherOffers(request, { ...cover, status: 'loa' }, teaches)).toEqual(nothing);
		expect(
			await teacherOffers(
				request,
				{ ...cover, removedAt: new Date('2026-10-01T00:00:00Z') },
				teaches
			)
		).toEqual(nothing);
		const self = { ...cover, cid: request.cid };
		expect(await teacherOffers(request, self, teaches)).toEqual(nothing);
		expect(await teacherOffers({ ...request, teacher: self.initials }, self, teaches)).toEqual(
			nothing
		);
	});

	it('offers a student without gradesheets no lesson, and their teacher today’s report', async () => {
		expect(await teacherOffers(noSheets, owner, teaches, null, done)).toEqual({
			...nothing,
			report: true,
			completeTraining: ['rating-exam']
		});
		expect(await teacherOffers(noSheets, cover, teaches)).toEqual({ ...nothing, report: true });
	});

	it('offers no lesson once a student’s gradesheets have ended', async () => {
		const ended = { ...request, gradesheetsEndedOn: '2026-11-01' };
		expect(await teacherOffers(ended, owner, teaches)).toMatchObject({ teach: false });
	});

	it('at Rating Exam: lessons go on, the claim is an evaluator’s, the result the examiner’s', async () => {
		expect(await teacherOffers(atExam, owner, teaches)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
		// The assigned teacher never examines, whatever they are qualified for.
		expect(await teacherOffers(atExam, owner, evaluates)).toMatchObject({ claim: false });
		expect(await teacherOffers(atExam, examiner, evaluates)).toEqual({
			...nothing,
			teach: true,
			report: true,
			claim: true
		});
		expect(await teacherOffers(atExam, examiner, teaches)).toMatchObject({ claim: false });

		const claimed = { ...atExam, reInstructor: 'EX' };
		expect(await teacherOffers(claimed, examiner, evaluates)).toEqual({
			...nothing,
			teach: true,
			report: true,
			result: true,
			evaluation: true
		});
		// Another qualified teacher covers: no result, no evaluation form.
		expect(await teacherOffers(claimed, cover, evaluates)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('offers nothing past training: Needs CATP keeps only the report', async () => {
		const catp: StudentRequest = { ...request, status: 'needs-catp' };
		expect(await teacherOffers(catp, owner, teaches)).toEqual({ ...nothing, report: true });
		expect(await teacherOffers(catp, cover, teaches)).toEqual({ ...nothing, report: true });
		for (const status of ['waitlist', 'certification-update', 'completed', 'withdrawn'] as const) {
			expect(await teacherOffers({ ...request, status }, owner, evaluates)).toEqual(nothing);
		}
	});

	it('offers Custom Training’s teacher either end of training', async () => {
		const custom: StudentRequest = { ...request, course: 'CUSTOM' };
		expect(await teacherOffers(custom, owner, levels(null), null, done)).toMatchObject({
			completeTraining: ['rating-exam', 'certification-update']
		});
	});
});

describe('reportRole', () => {
	it('is the assigned teacher’s, the examiner’s, or a qualified teacher’s cover', () => {
		expect(reportRole(request, owner, teaches)).toBe('teacher');
		// The assigned teacher and the examiner report whatever they are qualified for.
		expect(reportRole(request, owner, levels(null))).toBe('teacher');
		expect(reportRole({ ...atExam, reInstructor: 'EX' }, examiner, levels(null))).toBe('examiner');
		expect(reportRole(request, cover, teaches)).toBe('cover');
		expect(reportRole(request, cover, evaluates)).toBe('cover');
	});

	it('is none for a teacher not qualified on the course, on LOA, off the roster or the student', () => {
		expect(reportRole(request, cover, levels(null))).toBeNull();
		expect(reportRole(request, cover, levels('observer' as QualificationLevel))).toBeNull();
		expect(reportRole(request, { ...cover, status: 'loa' }, teaches)).toBeNull();
		expect(
			reportRole(request, { ...cover, removedAt: new Date('2026-10-01T00:00:00Z') }, teaches)
		).toBeNull();
		const self = { ...cover, cid: request.cid };
		expect(reportRole(request, self, teaches)).toBeNull();
		expect(reportRole({ ...request, teacher: self.initials }, self, teaches)).toBeNull();
	});

	it('is for a student at In Training, Rating Exam or Needs CATP, and no other', () => {
		for (const status of ['in-training', 'rating-exam', 'needs-catp'] as const) {
			expect(reportRole({ ...request, status }, cover, teaches)).toBe('cover');
			expect(reportRole({ ...request, status }, owner, teaches)).toBe('teacher');
		}
		for (const status of ['waitlist', 'certification-update', 'completed', 'withdrawn'] as const) {
			expect(reportRole({ ...request, status }, cover, teaches)).toBeNull();
			expect(reportRole({ ...request, status }, owner, teaches)).toBeNull();
		}
	});

	it('is any teacher’s for Custom Training, qualified or not', () => {
		const custom: StudentRequest = { ...request, course: 'CUSTOM' };
		expect(reportRole(custom, cover, levels(null))).toBe('cover');
		expect(reportRole(custom, { ...cover, status: 'loa' }, levels(null))).toBeNull();
	});

	it('is not a covering teacher’s for a withdrawn request', () => {
		expect(reportRole({ ...request, withdrawnAt: new Date() }, cover, teaches)).toBeNull();
	});
});

describe('examListed', () => {
	it('lists an exam for an evaluator who may claim it, and for its examiner', async () => {
		expect(await examListed(atExam, examiner, evaluates)).toBe(true);
		expect(await examListed({ ...atExam, reInstructor: 'EX' }, examiner, levels(null))).toBe(true);
	});

	it('never lists the assigned teacher’s own student, or the exam for someone who may not examine', async () => {
		expect(await examListed(atExam, owner, evaluates)).toBe(false);
		expect(await examListed(atExam, cover, teaches)).toBe(false);
		expect(await examListed({ ...atExam, cid: examiner.cid }, examiner, evaluates)).toBe(false);
	});
});

describe('teachesAnother', () => {
	it('is a gradesheet student at In Training or Rating Exam on a course they may teach', () => {
		expect(teachesAnother(request, cover, teaches)).toBe(true);
		expect(teachesAnother(atExam, cover, evaluates)).toBe(true);
	});

	it('is never their own student, nor themselves', () => {
		expect(teachesAnother(request, owner, teaches)).toBe(false);
		expect(teachesAnother({ ...request, cid: cover.cid }, cover, teaches)).toBe(false);
	});

	it('is not a student without gradesheets, at another status, or on a course they may not teach', () => {
		expect(teachesAnother(noSheets, cover, teaches)).toBe(false);
		expect(teachesAnother({ ...request, status: 'needs-catp' }, cover, teaches)).toBe(false);
		expect(teachesAnother({ ...request, status: 'waitlist' }, cover, teaches)).toBe(false);
		expect(teachesAnother(request, cover, levels(null))).toBe(false);
		expect(teachesAnother(request, { ...cover, status: 'loa' }, teaches)).toBe(false);
	});
});
