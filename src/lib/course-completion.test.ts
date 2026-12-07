import { describe, expect, it } from 'vitest';
import {
	afterTraining,
	afterTrainingOptions,
	canCompleteTraining,
	credentialChangeFor,
	formatHold,
	holdLabels,
	holdWarning,
	missingEvidence
} from './course-completion';
import { COURSES, isEnrollableCourseCode } from './courses';

describe('afterTraining', () => {
	// The four courses that end in a VATSIM rating exam.
	it('sends the rating-exam courses to the exam', () => {
		for (const course of ['S-GC', 'A-LC', 'T-RC', 'E-RC']) {
			expect(afterTraining(course, null)).toBe('rating-exam');
		}
	});

	it('sends the rest straight to the certification update', () => {
		expect(afterTraining('A-GC', null)).toBe('certification-update');
		expect(afterTraining('S-LC', null)).toBe('certification-update');
	});

	it('has an answer for every course on the form', () => {
		for (const course of COURSES) {
			expect(['rating-exam', 'certification-update']).toContain(afterTraining(course.code, null));
		}
	});
});

describe('credentialChangeFor', () => {
	it('gives a first certification to someone holding nothing', () => {
		expect(credentialChangeFor('S-GC', [])).toEqual({ action: 'set-certification', code: 'S-GC' });
	});

	it('moves a controller up the ladder', () => {
		expect(credentialChangeFor('A-GC', ['S-GC'])).toEqual({
			action: 'set-certification',
			code: 'A-GC'
		});
		expect(credentialChangeFor('E-RC', ['T-RC', 'S-LC'])).toEqual({
			action: 'set-certification',
			code: 'E-RC'
		});
	});

	it('grants an endorsement alongside the certification', () => {
		expect(credentialChangeFor('S-LC', ['A-GC'])).toEqual({
			action: 'grant-endorsement',
			code: 'S-LC'
		});
	});

	it('changes nothing when it is already held', () => {
		expect(credentialChangeFor('T-RC', ['T-RC'])).toEqual({
			action: 'none',
			reason: 'already-held'
		});
		expect(credentialChangeFor('S-LC', ['A-GC', 'S-LC'])).toEqual({
			action: 'none',
			reason: 'already-held'
		});
	});

	// The same rule the staff page and a change of certification apply.
	it('does not grant an endorsement that cannot be held', () => {
		expect(credentialChangeFor('S-LC', ['A-LC'])).toEqual({
			action: 'none',
			reason: 'cannot-hold'
		});
		expect(credentialChangeFor('S-LC', [])).toEqual({ action: 'none', reason: 'cannot-hold' });
	});

	// A card for a lower course must never take a higher certification away.
	it('never moves a controller down', () => {
		expect(credentialChangeFor('S-GC', ['A-LC'])).toEqual({
			action: 'none',
			reason: 'holds-higher'
		});
		expect(credentialChangeFor('T-RC', ['E-RC', 'T2-CTR'])).toEqual({
			action: 'none',
			reason: 'holds-higher'
		});
	});

	it('changes nothing for a course it does not know', () => {
		expect(credentialChangeFor('X-99', ['S-GC'])).toEqual({
			action: 'none',
			reason: 'no-credential'
		});
	});

	it('names a credential for every course on the form', () => {
		for (const course of COURSES.filter((c) => isEnrollableCourseCode(c.code))) {
			expect(credentialChangeFor(course.code, [])).not.toEqual({
				action: 'none',
				reason: 'no-credential'
			});
		}
	});

	// Custom Training earns nothing: finishing it changes no certification.
	it('changes nothing for Custom Training, which has no exam either', () => {
		expect(credentialChangeFor('CUSTOM', ['S-GC'])).toEqual({
			action: 'none',
			reason: 'no-credential'
		});
		expect(afterTraining('CUSTOM', null)).toBe('certification-update');
	});
});

const teacher = { cid: '100', initials: 'JR' };

function request(
	overrides: Partial<Parameters<typeof canCompleteTraining>[0]> = {}
): Parameters<typeof canCompleteTraining>[0] {
	return {
		cid: '200',
		course: 'T-RC',
		status: 'in-training',
		teacher: 'JR',
		teacherCid: null,
		reInstructor: null,
		...overrides
	};
}

describe('canCompleteTraining', () => {
	it('is for the teacher on the card, while in training', () => {
		expect(canCompleteTraining(request(), teacher)).toBe(true);
		// The board is edited by hand, and may hold a CID until initials exist.
		expect(canCompleteTraining(request({ teacher: 'jr' }), teacher)).toBe(true);
		expect(canCompleteTraining(request({ teacher: '100' }), teacher)).toBe(true);
	});

	it('is not for another teacher, or once training is over', () => {
		expect(canCompleteTraining(request({ teacher: 'SW' }), teacher)).toBe(false);
		expect(canCompleteTraining(request({ teacher: null }), teacher)).toBe(false);
		expect(canCompleteTraining(request({ status: 'rating-exam' }), teacher)).toBe(false);
		expect(canCompleteTraining(request({ status: 'waitlist' }), teacher)).toBe(false);
	});

	it('is never for their own request', () => {
		expect(canCompleteTraining(request({ cid: '100' }), teacher)).toBe(false);
	});

	it('goes by the CID the request holds, whatever pair the card shows', () => {
		// Another teacher's student, on a card that shows this teacher's pair.
		expect(canCompleteTraining(request({ teacherCid: '300' }), teacher)).toBe(false);
		// Their own, after they changed their initials.
		expect(canCompleteTraining(request({ teacher: 'SW', teacherCid: '100' }), teacher)).toBe(true);
	});
});

describe('holdWarning', () => {
	it('warns of no hold for an exam a holder of the rating never sits', () => {
		const trained = {
			trainingCompleted: '2026-10-01',
			reFailed: null,
			reInstructor: null,
			reCompleted: null
		};
		expect(holdWarning('S-GC', trained, 2)).toBeNull();
		expect(holdWarning('S-GC', trained, 1)).toBe(
			'This card will be held: missing RE Instructor, RE Completed.'
		);
	});

	it('names what a card sent to Audit with these values would lack', () => {
		expect(
			holdWarning(
				'T-RC',
				{
					trainingCompleted: null,
					reFailed: null,
					reInstructor: 'HI',
					reCompleted: '2026-10-05'
				},
				null
			)
		).toBe('This card will be held: missing Training Completed.');
		expect(
			holdWarning(
				'S-GC',
				{
					trainingCompleted: '2026-10-01',
					reFailed: null,
					reInstructor: null,
					reCompleted: null
				},
				null
			)
		).toBe('This card will be held: missing RE Instructor, RE Completed.');
	});

	it('says nothing for a card that has it all', () => {
		expect(
			holdWarning(
				'A-GC',
				{
					trainingCompleted: '2026-10-01',
					reFailed: null,
					reInstructor: null,
					reCompleted: null
				},
				null
			)
		).toBeNull();
	});

	it('names a Training Completed that is not after the form’s RE Failed', () => {
		expect(
			holdWarning(
				'S-GC',
				{
					trainingCompleted: '2026-10-20',
					reFailed: '2026-11-02',
					reInstructor: 'HI',
					reCompleted: '2026-10-05'
				},
				null
			)
		).toBe('This card will be held: missing Training Completed (after the failed exam).');
		expect(
			holdWarning(
				'S-GC',
				{
					trainingCompleted: '2026-11-10',
					reFailed: '2026-11-02',
					reInstructor: 'HI',
					reCompleted: '2026-10-05'
				},
				null
			)
		).toBeNull();
	});
});

describe('missingEvidence', () => {
	const full = {
		trainingCompleted: '2026-10-01',
		reFailed: null,
		reInstructor: 'HI',
		reCompleted: '2026-10-05'
	};
	const none = { trainingCompleted: null, reFailed: null, reInstructor: null, reCompleted: null };

	describe('after a failed exam', () => {
		const failed = { ...full, reFailed: '2026-11-02' };

		it('asks for Training Completed dated again, for each course kind', () => {
			for (const course of ['S-GC', 'A-GC']) {
				expect(
					missingEvidence(course, { ...failed, trainingCompleted: '2026-10-20' }, null)
				).toEqual(['training-completed-since-fail']);
			}
		});

		it('wants it after RE Failed, not on the same day', () => {
			expect(missingEvidence('S-GC', { ...failed, trainingCompleted: '2026-11-02' }, null)).toEqual(
				['training-completed-since-fail']
			);
		});

		it('is not held for training once Training Completed is later', () => {
			expect(missingEvidence('S-GC', { ...failed, trainingCompleted: '2026-11-10' }, null)).toEqual(
				[]
			);
		});

		it('reports only training-completed when it is missing outright', () => {
			expect(missingEvidence('S-GC', { ...failed, trainingCompleted: null }, null)).toEqual([
				'training-completed'
			]);
		});

		it('is unchanged with RE Failed empty', () => {
			for (const course of COURSES) {
				expect(missingEvidence(course.code, { ...none, reFailed: null }, null)).toEqual(
					missingEvidence(course.code, none, null)
				);
			}
		});
	});

	describe('for a student who already holds the rating', () => {
		const trained = { ...none, trainingCompleted: '2026-10-01' };

		it('lacks nothing with only Training Completed', () => {
			expect(missingEvidence('S-GC', trained, 2)).toEqual([]);
			expect(missingEvidence('E-RC', trained, 11)).toEqual([]);
		});

		it('still lacks the two RE fields for someone below the rating', () => {
			expect(missingEvidence('A-LC', trained, 2)).toEqual(['re-instructor', 're-completed']);
		});

		it('still asks for Training Completed, dated after a failed exam', () => {
			expect(missingEvidence('S-GC', none, 2)).toEqual(['training-completed']);
			expect(missingEvidence('S-GC', { ...trained, reFailed: '2026-11-02' }, 2)).toEqual([
				'training-completed-since-fail'
			]);
			const again = { ...trained, trainingCompleted: '2026-11-10', reFailed: '2026-11-02' };
			expect(missingEvidence('S-GC', again, 2)).toEqual([]);
		});
	});

	it('asks every course for Training Completed', () => {
		for (const course of COURSES) {
			expect(missingEvidence(course.code, none, null)).toContain('training-completed');
		}
	});

	it('asks the rating-exam courses for an examiner and RE Completed too', () => {
		for (const course of ['S-GC', 'A-LC', 'T-RC', 'E-RC']) {
			expect(missingEvidence(course, none, null)).toEqual([
				'training-completed',
				're-instructor',
				're-completed'
			]);
		}
	});

	// A-GC and S-LC have no exam, so nothing about one can hold them.
	it('asks the courses with no exam for nothing more', () => {
		for (const course of ['A-GC', 'S-LC']) {
			expect(missingEvidence(course, none, null)).toEqual(['training-completed']);
			expect(missingEvidence(course, { ...none, trainingCompleted: '2026-10-01' }, null)).toEqual(
				[]
			);
		}
	});

	// The mistake this exists for: an exam course dragged past its exam.
	it('holds an exam course that has its training date but no exam', () => {
		expect(missingEvidence('S-GC', { ...none, trainingCompleted: '2026-10-01' }, null)).toEqual([
			're-instructor',
			're-completed'
		]);
	});

	it('names each missing field on its own', () => {
		expect(missingEvidence('T-RC', { ...full, reCompleted: null }, null)).toEqual(['re-completed']);
		expect(missingEvidence('T-RC', { ...full, reInstructor: null }, null)).toEqual([
			're-instructor'
		]);
		expect(missingEvidence('T-RC', { ...full, trainingCompleted: null }, null)).toEqual([
			'training-completed'
		]);
	});

	it('finds nothing missing on a complete card, for every course', () => {
		for (const course of COURSES) {
			expect(missingEvidence(course.code, full, null)).toEqual([]);
		}
	});
});

describe('formatHold and holdLabels', () => {
	it('stores nothing when nothing is missing', () => {
		expect(formatHold([])).toBeNull();
		expect(holdLabels(null)).toEqual([]);
	});

	it('round-trips to the field names on the card', () => {
		const hold = formatHold(['training-completed', 're-instructor', 're-completed']);
		expect(holdLabels(hold)).toEqual(['Training Completed', 'RE Instructor', 'RE Completed']);
	});

	it('ignores a key it does not know', () => {
		expect(holdLabels('re-completed,something-else')).toEqual(['RE Completed']);
	});
});

describe('afterTrainingOptions', () => {
	it('gives the six standard courses exactly one way on', () => {
		for (const course of ['S-GC', 'A-LC', 'T-RC', 'E-RC']) {
			expect(afterTrainingOptions(course, null)).toEqual(['rating-exam']);
		}
		for (const course of ['A-GC', 'S-LC']) {
			expect(afterTrainingOptions(course, null)).toEqual(['certification-update']);
		}
	});

	// Only the teacher knows whether what they taught needs examining.
	it('leaves Custom Training to the teacher', () => {
		expect(afterTrainingOptions('CUSTOM', null)).toEqual(['rating-exam', 'certification-update']);
	});
});

describe('a student who already holds the rating', () => {
	// VATSIM's rating ids: OBS 1, S1 2, S2 3, S3 4, C1 5, C3 7, SUP 11, ADM 12.
	const EXAMS = [
		{ course: 'S-GC', below: 1, exam: 2, above: 3 },
		{ course: 'A-LC', below: 2, exam: 3, above: 4 },
		{ course: 'T-RC', below: 3, exam: 4, above: 5 },
		{ course: 'E-RC', below: 4, exam: 5, above: 7 }
	];

	it('skips the exam at or above its rating, and as a supervisor', () => {
		for (const { course, exam, above } of EXAMS) {
			for (const held of [exam, above, 11, 12]) {
				expect(afterTraining(course, held)).toBe('certification-update');
				expect(afterTrainingOptions(course, held)).toEqual(['certification-update']);
			}
		}
	});

	it('sits the exam below its rating, or with no rating read', () => {
		for (const { course, below } of EXAMS) {
			for (const held of [below, null]) {
				expect(afterTraining(course, held)).toBe('rating-exam');
				expect(afterTrainingOptions(course, held)).toEqual(['rating-exam']);
			}
		}
	});

	it('leaves Custom Training to the teacher whatever is held', () => {
		for (const held of [null, 1, 5, 11]) {
			expect(afterTrainingOptions('CUSTOM', held)).toEqual(['rating-exam', 'certification-update']);
		}
	});

	it('changes nothing for the courses with no exam', () => {
		for (const course of ['A-GC', 'S-LC']) {
			expect(afterTrainingOptions(course, 1)).toEqual(['certification-update']);
			expect(afterTrainingOptions(course, 5)).toEqual(['certification-update']);
		}
	});
});
