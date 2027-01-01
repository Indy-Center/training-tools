import { describe, expect, it } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { testSession } from '$lib/testing/identity';
import { STUDENT, TEACHER, seedStudent } from '$lib/testing/seed';
import { getEnrollmentByIssueKey } from './card-page';
import {
	examListed,
	isCover,
	mayOpenRequestPage,
	reportRole,
	teacherOffers,
	teachesAnother,
	type ActingTeacher,
	type RequestStanding,
	type StudentRequest
} from './student-actions';
import { CANT_TELL, type TrainingShares } from './training-share';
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
	teacherCid: null,
	reInstructor: null,
	reInstructorCid: null,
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

/** No shares saved: can't tell, so only the assigned teacher may not examine. */
const NONE = CANT_TELL;

/** Each teacher's lesson seconds, by CID. */
function known(seconds: Record<string, number>): TrainingShares {
	const byTeacher = new Map(Object.entries(seconds));
	const totalSeconds = [...byTeacher.values()].reduce((sum, s) => sum + s, 0);
	return { known: true, totalSeconds, byTeacher };
}

// The evaluator gave 60% of the training, the assigned teacher 40%.
const examinerOver = known({ [examiner.cid]: 6 * 3600, [owner.cid]: 4 * 3600 });
// The assigned teacher gave 60%, the evaluator 40%.
const ownerOver = known({ [owner.cid]: 6 * 3600, [examiner.cid]: 4 * 3600 });

const nothing = {
	teach: false,
	resume: null,
	changeNext: false,
	report: false,
	completeTraining: null,
	claim: false,
	claimRefused: null,
	result: false,
	release: false,
	evaluation: false
};

/** Where the student stands: every lesson plan passed, or still one to go with TWR-2 next. */
const done: RequestStanding = { courseEnds: true, next: null };
const midway: RequestStanding = { courseEnds: false, next: 'TWR-2' };

describe('teacherOffers', () => {
	it('offers the assigned teacher Teach, Change next lesson and the report midway', async () => {
		expect(await teacherOffers(request, owner, teaches, NONE, null, midway)).toEqual({
			...nothing,
			teach: true,
			changeNext: true,
			report: true
		});
	});

	it('offers the assigned teacher Mark training complete once the rule is met, and no next to change', async () => {
		expect(await teacherOffers(request, owner, teaches, NONE, null, done)).toEqual({
			...nothing,
			teach: true,
			report: true,
			completeTraining: ['rating-exam']
		});
	});

	it('offers neither Change next lesson nor Mark training complete where the standing is unread', async () => {
		expect(await teacherOffers(request, owner, teaches, NONE)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('offers a teacher covering neither, whatever the standing', async () => {
		expect(await teacherOffers(request, cover, teaches, NONE, null, midway)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
		expect(await teacherOffers(request, cover, teaches, NONE, null, done)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('offers no Change next lesson past In Training', async () => {
		expect(await teacherOffers(atExam, owner, teaches, NONE, null, midway)).toMatchObject({
			changeNext: false
		});
		const catp: StudentRequest = { ...request, status: 'needs-catp' };
		expect(await teacherOffers(catp, owner, teaches, NONE, null, midway)).toMatchObject({
			changeNext: false
		});
	});

	it('offers Resume in place of Teach while they have a draft for the student', async () => {
		const draft = { id: 'draft-sa-1', planCode: 'TWR-2' };
		expect(await teacherOffers(request, owner, teaches, NONE, draft)).toMatchObject({
			teach: false,
			resume: { id: 'draft-sa-1', code: 'TWR-2' }
		});
		// Whatever has changed since, the draft is theirs to resume.
		expect(
			await teacherOffers({ ...request, status: 'needs-catp' }, cover, levels(null), NONE, draft)
		).toMatchObject({ teach: false, resume: { id: 'draft-sa-1', code: 'TWR-2' } });
	});

	it('offers a teacher covering Teach and the report: the end is the assigned teacher’s', async () => {
		expect(await teacherOffers(request, cover, teaches, NONE)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('offers nothing to a teacher who may not teach the course, is on LOA, or is the student', async () => {
		expect(await teacherOffers(request, cover, levels(null), NONE)).toEqual(nothing);
		expect(
			await teacherOffers(request, cover, levels('observer' as QualificationLevel), NONE)
		).toEqual(nothing);
		expect(await teacherOffers(request, { ...cover, status: 'loa' }, teaches, NONE)).toEqual(
			nothing
		);
		expect(
			await teacherOffers(
				request,
				{ ...cover, removedAt: new Date('2026-10-01T00:00:00Z') },
				teaches,
				NONE
			)
		).toEqual(nothing);
		const self = { ...cover, cid: request.cid };
		expect(await teacherOffers(request, self, teaches, NONE)).toEqual(nothing);
		expect(
			await teacherOffers({ ...request, teacher: self.initials }, self, teaches, NONE)
		).toEqual(nothing);
	});

	it('offers a student without gradesheets no lesson, and their teacher today’s report', async () => {
		expect(await teacherOffers(noSheets, owner, teaches, NONE, null, done)).toEqual({
			...nothing,
			report: true,
			completeTraining: ['rating-exam']
		});
		expect(await teacherOffers(noSheets, cover, teaches, NONE)).toEqual({
			...nothing,
			report: true
		});
	});

	it('offers no lesson once a student’s gradesheets have ended', async () => {
		const ended = { ...request, gradesheetsEndedOn: '2026-11-01' };
		expect(await teacherOffers(ended, owner, teaches, NONE)).toMatchObject({ teach: false });
	});

	it('at Rating Exam: lessons go on, the claim is an evaluator’s, the result the examiner’s', async () => {
		expect(await teacherOffers(atExam, owner, teaches, NONE)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
		// Can't tell: the assigned teacher never examines, whatever they are qualified for.
		expect(await teacherOffers(atExam, owner, evaluates, NONE)).toMatchObject({ claim: false });
		expect(await teacherOffers(atExam, examiner, evaluates, NONE)).toEqual({
			...nothing,
			teach: true,
			report: true,
			claim: true
		});
		expect(await teacherOffers(atExam, examiner, teaches, NONE)).toMatchObject({ claim: false });

		const claimed = { ...atExam, reInstructor: 'EX' };
		expect(await teacherOffers(claimed, examiner, evaluates, NONE)).toEqual({
			...nothing,
			teach: true,
			report: true,
			result: true,
			release: true,
			evaluation: true
		});
		// Another qualified teacher covers: no result, no evaluation form.
		expect(await teacherOffers(claimed, cover, evaluates, NONE)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
	});

	it('at Rating Exam by the 40% rule: no claim over 40%, and why', async () => {
		expect(await teacherOffers(atExam, examiner, evaluates, examinerOver)).toMatchObject({
			claim: false,
			claimRefused: "You gave 60% of their training, so you can't examine."
		});
		expect(await teacherOffers(atExam, examiner, evaluates, ownerOver)).toMatchObject({
			claim: true,
			claimRefused: null
		});
		// Nothing to say to a teacher who doesn't evaluate the course, or once it is claimed.
		expect(await teacherOffers(atExam, examiner, teaches, examinerOver)).toMatchObject({
			claim: false,
			claimRefused: null
		});
		expect(
			await teacherOffers({ ...atExam, reInstructor: 'HI' }, examiner, evaluates, examinerOver)
		).toMatchObject({ claim: false, claimRefused: null });
	});

	it('at Rating Exam by the 40% rule: the assigned teacher at 40% or less claims', async () => {
		expect(await teacherOffers(atExam, owner, evaluates, examinerOver)).toMatchObject({
			claim: true
		});
		// Over it, they are told why, as anyone over it is.
		expect(await teacherOffers(atExam, owner, evaluates, ownerOver)).toMatchObject({
			claim: false,
			claimRefused: "You gave 60% of their training, so you can't examine."
		});
		// Can't tell: they may not, and it isn't the 40% that refuses them.
		expect(await teacherOffers(atExam, owner, evaluates, NONE)).toMatchObject({
			claim: false,
			claimRefused: null
		});
	});

	it('at Rating Exam by the 40% rule: no result over 40%, even on the card', async () => {
		const claimed = { ...atExam, reInstructor: 'EX' };
		expect(await teacherOffers(claimed, examiner, evaluates, examinerOver)).toMatchObject({
			result: false,
			evaluation: false
		});
		const theirs = { ...atExam, reInstructor: 'OW' };
		expect(await teacherOffers(theirs, owner, evaluates, examinerOver)).toMatchObject({
			result: true,
			evaluation: true
		});
	});

	it('offers nothing past training: Needs CATP keeps only the report', async () => {
		const catp: StudentRequest = { ...request, status: 'needs-catp' };
		expect(await teacherOffers(catp, owner, teaches, NONE)).toEqual({ ...nothing, report: true });
		expect(await teacherOffers(catp, cover, teaches, NONE)).toEqual({ ...nothing, report: true });
		for (const status of ['waitlist', 'certification-update', 'completed', 'withdrawn'] as const) {
			expect(await teacherOffers({ ...request, status }, owner, evaluates, NONE)).toEqual(nothing);
		}
	});

	it('offers Custom Training’s teacher either end of training', async () => {
		const custom: StudentRequest = { ...request, course: 'CUSTOM' };
		expect(await teacherOffers(custom, owner, levels(null), NONE, null, done)).toMatchObject({
			completeTraining: ['rating-exam', 'certification-update']
		});
	});
});

describe('teacherOffers, where the request holds a CID', () => {
	// A second teacher who took the assigned teacher's pair, and the examiner's.
	const sameAsOwner: ActingTeacher = { ...cover, initials: 'OW' };
	const sameAsExaminer: ActingTeacher = { ...cover, initials: 'EX' };
	const held: StudentRequest = { ...request, teacherCid: owner.cid };

	it('offers the end of training and the next lesson to the held teacher alone', async () => {
		expect(await teacherOffers(held, sameAsOwner, teaches, NONE, null, midway)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
		expect(await teacherOffers(held, sameAsOwner, teaches, NONE, null, done)).toMatchObject({
			completeTraining: null
		});
		// The held teacher keeps them, whatever pair identity gives them now.
		const renamed = { ...owner, initials: 'ZZ' };
		expect(await teacherOffers(held, renamed, teaches, NONE, null, midway)).toMatchObject({
			changeNext: true
		});
		expect(
			await teacherOffers(held, { ...owner, initials: null }, teaches, NONE, null, done)
		).toEqual({ ...nothing, teach: true, report: true, completeTraining: ['rating-exam'] });
	});

	it('offers the result and the release to the held examiner alone', async () => {
		const claimed = { ...atExam, reInstructor: 'EX', reInstructorCid: examiner.cid };
		expect(await teacherOffers(claimed, sameAsExaminer, evaluates, NONE)).toEqual({
			...nothing,
			teach: true,
			report: true
		});
		expect(
			await teacherOffers(claimed, { ...examiner, initials: null }, evaluates, NONE)
		).toMatchObject({ result: true, release: true, evaluation: true });
	});

	it('offers the examiner no result once they no longer evaluate the course, but the release', async () => {
		const claimed = { ...atExam, reInstructor: 'EX', reInstructorCid: examiner.cid };
		expect(await teacherOffers(claimed, examiner, teaches, NONE)).toMatchObject({
			result: false,
			evaluation: false,
			release: true
		});
		const allowed = { ...claimed, allowedExaminers: [{ cid: examiner.cid, by: '3000900', at: 1 }] };
		expect(await teacherOffers(allowed, examiner, teaches, NONE)).toMatchObject({
			result: true,
			evaluation: true
		});
	});

	it('files a report as the held teacher or examiner, and as a cover otherwise', () => {
		expect(reportRole(held, sameAsOwner, teaches)).toBe('cover');
		expect(reportRole(held, { ...owner, initials: null }, levels(null))).toBe('teacher');
		const claimed = { ...atExam, reInstructor: 'EX', reInstructorCid: examiner.cid };
		expect(reportRole(claimed, sameAsExaminer, levels(null))).toBeNull();
		expect(reportRole(claimed, { ...examiner, initials: null }, levels(null))).toBe('examiner');
	});

	it('takes a lesson as a cover by the held CID', () => {
		expect(isCover(held, sameAsOwner)).toBe(true);
		expect(isCover(held, { ...owner, initials: null })).toBe(false);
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
		expect(await examListed(atExam, examiner, evaluates, NONE)).toBe(true);
		expect(await examListed({ ...atExam, reInstructor: 'EX' }, examiner, evaluates, NONE)).toBe(
			true
		);
	});

	it('does not list a claimed exam for its examiner once they no longer evaluate the course', async () => {
		const claimed = { ...atExam, reInstructor: 'EX' };
		expect(await examListed(claimed, examiner, teaches, NONE)).toBe(false);
		expect(await examListed(claimed, examiner, levels(null), NONE)).toBe(false);
		// Unless a training admin allowed them for this exam.
		const allowed = { ...claimed, allowedExaminers: [{ cid: examiner.cid, by: '3000900', at: 1 }] };
		expect(await examListed(allowed, examiner, teaches, NONE)).toBe(true);
	});

	it('never lists the exam for someone who may not examine', async () => {
		// Can't tell: the assigned teacher may not.
		expect(await examListed(atExam, owner, evaluates, NONE)).toBe(false);
		expect(await examListed(atExam, cover, teaches, NONE)).toBe(false);
		expect(await examListed({ ...atExam, cid: examiner.cid }, examiner, evaluates, NONE)).toBe(
			false
		);
	});

	// The assigned teacher is judged as anyone else is: at 40% or less they may examine.
	it('lists the assigned teacher’s own student when they may claim or record it', async () => {
		expect(await examListed(atExam, owner, evaluates, examinerOver)).toBe(true);
		expect(
			await examListed({ ...atExam, reInstructor: 'OW' }, owner, evaluates, examinerOver)
		).toBe(true);
		// Over 40%, listed so the row says why, as for any evaluator.
		expect(await examListed(atExam, owner, evaluates, ownerOver)).toBe(true);
	});

	// Listed, so the row can say why they can't claim it.
	it('lists an unclaimed exam for an evaluator over 40%', async () => {
		expect(await examListed(atExam, examiner, evaluates, examinerOver)).toBe(true);
		expect(
			await examListed({ ...atExam, reInstructor: 'HI' }, examiner, evaluates, examinerOver)
		).toBe(false);
	});

	it('does not list a claimed exam for its examiner over 40%', async () => {
		expect(
			await examListed({ ...atExam, reInstructor: 'EX' }, examiner, evaluates, examinerOver)
		).toBe(false);
	});
});

describe('isCover', () => {
	it('is a lesson of another teacher’s student, whether they are assigned by initials or CID', () => {
		expect(isCover(request, cover)).toBe(true);
		expect(isCover({ ...request, teacher: owner.cid }, cover)).toBe(true);
		expect(isCover({ ...request, teacher: null }, cover)).toBe(true);
	});

	it('is not the teacher’s own student, by initials or CID', () => {
		expect(isCover(request, owner)).toBe(false);
		expect(isCover({ ...request, teacher: owner.cid }, owner)).toBe(false);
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

describe('teacherOffers: Release this exam', () => {
	const claimed = { ...atExam, reInstructor: 'EX' };

	it('offers it to the examiner on the card, by initials or CID', async () => {
		expect(await teacherOffers(claimed, examiner, evaluates, NONE)).toMatchObject({
			release: true
		});
		expect(
			await teacherOffers({ ...atExam, reInstructor: examiner.cid }, examiner, evaluates, NONE)
		).toMatchObject({ release: true });
	});

	// The 40% rule keeps them from the result, not from giving the exam up.
	it('offers it to the examiner the 40% rule keeps from the result', async () => {
		expect(await teacherOffers(claimed, examiner, evaluates, examinerOver)).toMatchObject({
			result: false,
			release: true
		});
	});

	it('offers it to no other teacher, and on no exam nobody has claimed', async () => {
		expect(await teacherOffers(claimed, cover, evaluates, NONE)).toMatchObject({ release: false });
		expect(await teacherOffers(claimed, owner, evaluates, NONE)).toMatchObject({ release: false });
		expect(await teacherOffers(atExam, examiner, evaluates, NONE)).toMatchObject({
			release: false
		});
		expect(
			await teacherOffers({ ...claimed, status: 'needs-catp' }, examiner, evaluates, NONE)
		).toMatchObject({ release: false });
	});
});

describe('mayOpenRequestPage', () => {
	/** The seeded student's request (`TRK-1`), and who may open it. */
	async function opens(cid: string, roles: string[], request = {}) {
		const db = testDb();
		await seedStudent(db, { request: { status: 'in-training', ...request } });
		const enrollment = (await getEnrollmentByIssueKey(db, 'TRK-1'))!;
		return mayOpenRequestPage(db, testSession({ cid }, roles), enrollment);
	}

	it('lets a member who manages students open any request with a card, teacher or not', async () => {
		expect(await opens('3000500', ['training:students:manage'])).toBe(true);
		expect(await opens('3000500', ['training:students:manage'], { status: 'waitlist' })).toBe(true);
	});

	it('lets a training admin, and a teacher on the course, open it; nobody else', async () => {
		expect(await opens('3000501', ['training:admin'])).toBe(true);
		expect(await opens(TEACHER.cid, [])).toBe(true);
		expect(await opens(STUDENT.cid, [])).toBe(false);
		expect(await opens('3000502', ['training:certifications:edit'])).toBe(false);
	});
});
