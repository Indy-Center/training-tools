import { describe, expect, it } from 'vitest';
import {
	ownTimeline,
	stepWords,
	type TimelineInput,
	type TimelineLesson,
	type TimelineRecord
} from './own-timeline';

/**
 * "Your training request": the request's own steps, and a line per lesson
 * among them. Courses, plans, lessons and records are made up.
 */

const PLANS = [
	{ id: 'p1', code: 'X-1', title: 'Made-up first lesson', isExam: false },
	{ id: 'p2', code: 'X-2', title: 'Made-up second lesson', isExam: false },
	{ id: 'p3', code: 'X-3', title: 'Made-up third lesson', isExam: false },
	{ id: 'px', code: 'X-EX', title: 'Made-up exam', isExam: true }
];

const base: TimelineInput = {
	course: 'S-GC',
	status: 'in-training',
	joinedOn: '2026-09-01',
	vatusaAssignedOn: null,
	vatusaCompletedOn: null,
	teacherAssignedOn: '2026-10-01',
	reFailedOn: null,
	examiner: null,
	examinerNamed: false,
	heldRating: null,
	plans: null,
	lessons: [],
	passed: [],
	credited: [],
	nextPlanId: null,
	records: null
};

/** Each step as `key:state`. */
function shape(input: Partial<TimelineInput>): string[] {
	return ownTimeline({ ...base, ...input }).map((step) => `${step.key}:${step.state}`);
}

/**
 * A lesson on `planId` stored as passed (`ok`) or not passed, its one required
 * task at the minimum or below; `extra` gives another stored result.
 */
function lesson(
	id: string,
	planId: string,
	day: string,
	ok: boolean,
	extra: Partial<TimelineLesson> = {}
): TimelineLesson {
	const plan = PLANS.find((p) => p.id === planId)!;
	return {
		id,
		planId,
		code: plan.code,
		title: plan.title,
		startedAt: new Date(`${day}T19:00:00Z`),
		day,
		minimumPosition: 3,
		lines: [
			{
				taskId: `${planId}-t1`,
				required: true,
				mark: { position: ok ? 3 : 2, number: ok ? 3 : 2, label: ok ? 'Steady' : 'Shaky' }
			}
		],
		result: ok ? 'passed' : 'not-passed',
		vatusaRecordId: null,
		voided: null,
		...extra
	};
}

describe('ownTimeline, the request’s own steps', () => {
	it('on the waitlist of a course off gradesheets: one Training step, waiting on a teacher', () => {
		const steps = ownTimeline({
			...base,
			status: 'waitlist',
			teacherAssignedOn: null
		});
		expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:current',
			'training:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(steps[0]).toMatchObject({ label: 'Joined the waitlist', date: '2026-09-01' });
		expect(steps[1]).toMatchObject({
			label: 'Waiting for a teacher assignment',
			date: null
		});
		expect(steps[2]).toMatchObject({ label: 'Training' });
		expect(steps[3]).toMatchObject({ label: 'Rating exam', detail: null });
		expect(steps[4]).toMatchObject({ label: 'Course complete' });
	});

	it('gives VATUSA’s course where there is one, and the teacher waits on its pass', () => {
		expect(shape({ course: 'T-RC', status: 'waitlist', teacherAssignedOn: null })).toEqual([
			'waitlist:done',
			'vatusa-assigned:current',
			'vatusa-passed:upcoming',
			'teacher:upcoming',
			'training:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
		const steps = ownTimeline({
			...base,
			course: 'T-RC',
			status: 'waitlist',
			teacherAssignedOn: null,
			vatusaAssignedOn: '2026-09-05',
			vatusaCompletedOn: '2026-09-20'
		});
		expect(steps.slice(1, 4)).toMatchObject([
			{ label: 'VATUSA Academy course assigned', state: 'done', date: '2026-09-05' },
			{ label: 'VATUSA Academy course passed', state: 'done', date: '2026-09-20' },
			{ label: 'Waiting for a teacher assignment', state: 'current' }
		]);
	});

	describe('words by state', () => {
		const labels = (input: Partial<TimelineInput>) =>
			Object.fromEntries(
				ownTimeline({ ...base, ...input }).map((s) => [s.key, `${s.state}: ${s.label}`])
			);

		it('request at Waitlist with no Academy course: the teacher step is current', () => {
			expect(labels({ status: 'waitlist', teacherAssignedOn: null }).teacher).toBe(
				'current: Waiting for a teacher assignment'
			);
		});

		it('request waiting on the Academy course: teacher upcoming, assigned current, passed upcoming', () => {
			const l = labels({ course: 'T-RC', status: 'waitlist', teacherAssignedOn: null });
			expect(l.teacher).toBe('upcoming: Teacher assignment');
			expect(l['vatusa-assigned']).toBe(
				'current: Waiting for the VATUSA Academy course to be assigned'
			);
			expect(l['vatusa-passed']).toBe('upcoming: Pass the VATUSA Academy course');
		});

		it('assigned but not passed: passed is current', () => {
			const l = labels({
				course: 'T-RC',
				status: 'waitlist',
				teacherAssignedOn: null,
				vatusaAssignedOn: '2026-09-05'
			});
			expect(l['vatusa-assigned']).toBe('done: VATUSA Academy course assigned');
			expect(l['vatusa-passed']).toBe('current: Pass the VATUSA Academy course');
		});

		it('request with a teacher and a passed course: every step done', () => {
			const l = labels({
				course: 'T-RC',
				vatusaAssignedOn: '2026-09-05',
				vatusaCompletedOn: '2026-09-20'
			});
			expect(l.teacher).toBe('done: Teacher assigned');
			expect(l['vatusa-passed']).toBe('done: VATUSA Academy course passed');
		});

		it('stepWords falls back to the course’s plain name for a state a step never takes', () => {
			expect(stepWords('vatusa-assigned', 'upcoming')).toBe('VATUSA Academy course');
		});
	});

	it('marks the written course passed as current once it is assigned', () => {
		expect(
			shape({ course: 'S-LC', status: 'waitlist', vatusaAssignedOn: '2026-09-05' }).slice(1, 3)
		).toEqual(['vatusa-assigned:done', 'vatusa-passed:current']);
	});

	it('leaves the rating exam out for a course with none', () => {
		expect(shape({ course: 'A-GC' })).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:current',
			'complete:upcoming'
		]);
	});

	it('in training: the teacher assigned on the card’s date, training current', () => {
		const steps = ownTimeline(base);
		expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(steps[1].date).toBe('2026-10-01');
	});

	it('at the rating exam: training done, the exam current with its examiner', () => {
		const steps = ownTimeline({ ...base, status: 'rating-exam', examiner: 'Ana Ruiz' });
		expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:done',
			'exam:current',
			'complete:upcoming'
		]);
		expect(steps[3].detail).toBe('Examiner: Ana Ruiz');
		expect(ownTimeline({ ...base, status: 'rating-exam' })[3].detail).toBe('No examiner yet');
	});

	it('at Needs CATP: training done, then the plan being put together', () => {
		const steps = ownTimeline({ ...base, status: 'needs-catp' });
		expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:done',
			'catp:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(steps[3].label).toBe('Corrective Action Training Plan');
	});

	it('at Needs CATP: the rating exam not passed on the card’s RE Failed day, before the plan', () => {
		const steps = ownTimeline({ ...base, status: 'needs-catp', reFailedOn: '2026-11-18' });
		expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:done',
			'exam-failed:unmet',
			'catp:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(steps[3]).toMatchObject({
			label: 'Rating exam not passed',
			said: 'not passed',
			date: '2026-11-18'
		});
	});

	it('shows the failed exam line at any status once the card has a fail date', () => {
		for (const status of [
			'in-training',
			'rating-exam',
			'certification-update',
			'audit',
			'completed'
		]) {
			const keys = shape({ status, reFailedOn: '2026-11-18' });
			expect(keys, status).toContain('exam-failed:unmet');
			expect(keys, status).not.toContain('catp:current');
		}
	});

	it('keeps the plan, done, between the failed exam and the next once they are recommended again', () => {
		for (const status of ['rating-exam', 'certification-update', 'audit', 'completed']) {
			const keys = shape({ status, reFailedOn: '2026-11-18' });
			const failed = keys.indexOf('exam-failed:unmet');
			expect(keys[failed + 1], status).toBe('catp:done');
			expect(keys[failed + 2], status).toMatch(/^exam:/);
		}
		const steps = ownTimeline({ ...base, status: 'rating-exam', reFailedOn: '2026-11-18' });
		expect(steps.find((s) => s.key === 'catp')).toMatchObject({
			label: 'Corrective Action Training Plan',
			date: null
		});
	});

	it('has no plan step without a failed exam, or back in training after one', () => {
		expect(shape({ status: 'rating-exam', reFailedOn: null })).not.toContain('catp:done');
		expect(shape({ status: 'in-training', reFailedOn: '2026-11-18' })).not.toContain('catp:done');
	});

	it('at Rating Exam puts the failed exam line and the plan between training and the exam', () => {
		const steps = ownTimeline({ ...base, status: 'rating-exam', reFailedOn: '2026-11-18' });
		expect(steps.map((s) => s.key).slice(-4)).toEqual(['exam-failed', 'catp', 'exam', 'complete']);
		expect(steps.find((s) => s.key === 'exam-failed')).toMatchObject({
			label: 'Rating exam not passed',
			said: 'not passed',
			date: '2026-11-18'
		});
	});

	it('at Completed every step is done, the course complete on the day it closed', () => {
		const steps = ownTimeline({
			...base,
			status: 'completed',
			reFailedOn: '2026-11-18',
			closedOn: '2026-12-01'
		});
		expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:done',
			'exam-failed:unmet',
			'catp:done',
			'exam:done',
			'complete:done'
		]);
		expect(steps.at(-1)).toMatchObject({ label: 'Course complete', date: '2026-12-01' });
	});

	it('withdrawn or removed: what happened, then how it ended, and no step still to come', () => {
		const waiting = ownTimeline({
			...base,
			status: 'withdrawn',
			teacherAssignedOn: null,
			closedOn: '2026-10-05'
		});
		expect(waiting.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'closed:cancelled'
		]);
		expect(waiting[1]).toMatchObject({ label: 'Withdrawn', said: 'withdrawn', date: '2026-10-05' });

		const afterAnExam = ownTimeline({
			...base,
			status: 'removed',
			reFailedOn: '2026-11-18',
			closedOn: '2026-11-30'
		});
		expect(afterAnExam.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:done',
			'exam-failed:unmet',
			'closed:cancelled'
		]);
		expect(afterAnExam[3]).toMatchObject({ label: 'Removed', said: 'removed' });
	});

	it('has no failed exam line without a fail date', () => {
		for (const status of ['needs-catp', 'rating-exam', 'audit', 'completed']) {
			expect(shape({ status, reFailedOn: null }), status).not.toContain('exam-failed:unmet');
		}
	});

	it('lists the lesson plans in place of Training when there are some', () => {
		expect(shape({ plans: PLANS, nextPlanId: 'p1' })).toEqual([
			'waitlist:done',
			'teacher:done',
			'plan:p1:current',
			'plan:p2:upcoming',
			'plan:p3:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
		const next = ownTimeline({ ...base, plans: PLANS, nextPlanId: 'p1' })[2];
		expect(next).toMatchObject({
			label: 'X-1 Made-up first lesson',
			detail: 'Next lesson',
			date: null,
			link: null
		});
	});

	it('on the waitlist of a course that is on: every plan still to come', () => {
		expect(shape({ status: 'waitlist', teacherAssignedOn: null, plans: PLANS })).toEqual([
			'waitlist:done',
			'teacher:current',
			'plan:p1:upcoming',
			'plan:p2:upcoming',
			'plan:p3:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
	});

	it('at Audit: everything done but the course, which is current', () => {
		expect(shape({ status: 'certification-update' })).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:done',
			'exam:done',
			'complete:current'
		]);
	});
});

describe('ownTimeline, for a student who already holds the rating', () => {
	const keys = (input: Partial<TimelineInput>) =>
		ownTimeline({ ...base, ...input }).map((step) => step.key);

	it('shows no exam step to a holder in training', () => {
		expect(keys({ heldRating: 2 })).not.toContain('exam');
		expect(keys({ course: 'E-RC', heldRating: 11 })).not.toContain('exam');
	});

	it('shows it to a student below the rating, or with no rating read', () => {
		expect(keys({ heldRating: 1 })).toContain('exam');
		expect(keys({ heldRating: null })).toContain('exam');
	});

	it('keeps it for a holder whose request is at the exam', () => {
		expect(keys({ status: 'rating-exam', heldRating: 2 })).toContain('exam');
	});

	// Passing the exam is what gave them the rating: the step stays, done.
	it('keeps it once the exam was sat, though they now hold the rating', () => {
		const sat = shape({ status: 'certification-update', examinerNamed: true, heldRating: 2 });
		expect(sat).toContain('exam:done');
		const failed = keys({ status: 'needs-catp', reFailedOn: '2026-11-18', heldRating: 2 });
		expect(failed).toContain('exam');
	});
});

describe('ownTimeline, a line per lesson', () => {
	/** X-1 passed; X-2 not passed, then passed; X-1 again, short of its pass. */
	const LESSONS = [
		lesson('a', 'p1', '2026-10-05', true),
		lesson('b', 'p2', '2026-10-12', false),
		lesson('c', 'p2', '2026-10-19', true),
		lesson('d', 'p1', '2026-10-26', false, { result: 'neutral' })
	];

	it('gives each lesson by date: done passed, unmet not passed, note short of a pass', () => {
		const steps = ownTimeline({
			...base,
			plans: PLANS,
			lessons: LESSONS,
			passed: ['p1', 'p2'],
			nextPlanId: 'p3'
		});
		expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
			'waitlist:done',
			'teacher:done',
			'lesson:a:done',
			'lesson:b:unmet',
			'lesson:c:done',
			'lesson:d:note',
			'plan:p3:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(steps[3]).toEqual({
			key: 'lesson:b',
			label: 'X-2 Made-up second lesson',
			state: 'unmet',
			said: 'not passed',
			date: '2026-10-12',
			// A lesson not passed has no word beside it (decision 0051).
			detail: null,
			link: { href: '/gradesheets/b', text: 'Gradesheet' }
		});
		expect(steps[2]).toMatchObject({ date: '2026-10-05', link: { href: '/gradesheets/a' } });
		expect(steps[5]).toMatchObject({ said: 'already passed', detail: null });
	});

	it('says incomplete for a lesson with a required task not observed', () => {
		const unobserved = lesson('e', 'p2', '2026-10-12', true, {
			lines: [{ taskId: 'p2-t1', required: true, mark: 'not-observed' }],
			result: 'incomplete'
		});
		const steps = ownTimeline({ ...base, plans: PLANS, lessons: [LESSONS[0], unobserved] });
		expect(steps[3]).toMatchObject({ key: 'lesson:e', state: 'unmet', said: 'incomplete' });
	});

	it('shows the result each gradesheet stores, and judges nothing again from its lines', () => {
		// By their lines alone the first passes and the second, a repeat, would be a note.
		const steps = ownTimeline({
			...base,
			plans: PLANS,
			lessons: [
				lesson('a', 'p1', '2026-10-05', true, { result: 'incomplete' }),
				lesson('d', 'p1', '2026-10-26', false, { result: 'passed' })
			]
		});
		expect(steps.slice(2, 4).map((s) => [s.key, s.state, s.said])).toEqual([
			['lesson:a', 'unmet', 'incomplete'],
			['lesson:d', 'done', null]
		]);
	});

	it('takes the plans passed from the request’s passes, not from the lessons', () => {
		// A pass kept though no lesson stored as passed remains; and a passed lesson with no pass kept.
		expect(
			shape({
				plans: PLANS,
				lessons: [
					lesson('a', 'p1', '2026-10-05', true, { result: 'incomplete' }),
					lesson('b', 'p2', '2026-10-12', true)
				],
				passed: ['p1'],
				nextPlanId: 'p3'
			}).slice(2)
		).toEqual([
			'lesson:a:unmet',
			'lesson:b:done',
			'plan:p3:current',
			'plan:p2:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
	});

	it('orders lessons by their start, not the order they were filed in', () => {
		const late = lesson('late', 'p2', '2026-10-01', false);
		expect(shape({ plans: PLANS, lessons: [LESSONS[0], late] }).slice(2, 4)).toEqual([
			'lesson:late:unmet',
			'lesson:a:done'
		]);
	});

	it('lists a plan still to come after the lessons, and not one passed', () => {
		expect(
			shape({
				plans: PLANS,
				lessons: LESSONS.slice(0, 2),
				passed: ['p1'],
				nextPlanId: 'p2'
			}).slice(2)
		).toEqual([
			'lesson:a:done',
			'lesson:b:unmet',
			'plan:p2:current',
			'plan:p3:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
	});

	it('at the rating exam: every lesson listed, nothing still to come', () => {
		const passed = [lesson('a', 'p1', '2026-10-05', true), lesson('c', 'p2', '2026-10-19', true)];
		passed.push(lesson('e', 'p3', '2026-10-30', true));
		expect(
			shape({
				status: 'rating-exam',
				plans: PLANS,
				lessons: passed,
				passed: ['p1', 'p2', 'p3']
			})
		).toEqual([
			'waitlist:done',
			'teacher:done',
			'lesson:a:done',
			'lesson:c:done',
			'lesson:e:done',
			'exam:current',
			'complete:upcoming'
		]);
	});

	it('gives a voided lesson its own line, counting towards nothing', () => {
		const voided = { wrongStudent: false };
		const steps = ownTimeline({
			...base,
			plans: PLANS,
			lessons: [
				lesson('a', 'p1', '2026-10-05', true, { voided }),
				lesson('d', 'p1', '2026-10-26', false)
			],
			nextPlanId: 'p1'
		});
		expect(steps.map((s) => `${s.key}:${s.state}`).slice(2, 5)).toEqual([
			'lesson:a:cancelled',
			// The voided pass doesn't stand, so this one was stored as not passed.
			'lesson:d:unmet',
			'plan:p1:current'
		]);
		expect(steps[2]).toEqual({
			key: 'lesson:a',
			label: 'X-1 Made-up first lesson',
			state: 'cancelled',
			said: 'voided',
			date: '2026-10-05',
			detail: 'Voided',
			link: { href: '/gradesheets/a', text: 'Gradesheet' }
		});
	});

	it('gives no line for a lesson filed for the wrong student', () => {
		const voided = { wrongStudent: true };
		expect(
			shape({ plans: PLANS, lessons: [lesson('a', 'p1', '2026-10-05', true, { voided })] })
		).toEqual([
			'waitlist:done',
			'teacher:done',
			'plan:p1:upcoming',
			'plan:p2:upcoming',
			'plan:p3:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
	});

	it('gives a credited plan as skipped, first, and a lesson on it as a note', () => {
		const steps = ownTimeline({
			...base,
			plans: PLANS,
			credited: ['p1'],
			lessons: [lesson('d', 'p1', '2026-10-26', false)],
			nextPlanId: 'p2'
		});
		expect(steps.map((s) => `${s.key}:${s.state}`).slice(2)).toEqual([
			'plan:p1:skipped',
			'lesson:d:note',
			'plan:p2:current',
			'plan:p3:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(steps[2]).toEqual({
			key: 'plan:p1',
			label: 'X-1 Made-up first lesson',
			state: 'skipped',
			said: 'credited',
			date: null,
			detail: 'Credited',
			link: null
		});
	});

	describe('training with no lesson plan, from VATUSA’s records', () => {
		const record = (id: number, day: string, more: Partial<TimelineRecord> = {}) => ({
			id,
			facility: 'ZID',
			day,
			at: new Date(`${day}T20:00:00Z`),
			location: 1 as const,
			otsStatus: 0 as const,
			...more
		});
		const filed = lesson('a', 'p1', '2026-10-05', true, { vatusaRecordId: 501 });

		it('gives ours since the request with no gradesheet among the lessons, as notes', () => {
			const steps = ownTimeline({
				...base,
				plans: PLANS,
				lessons: [filed],
				nextPlanId: 'p2',
				records: [
					record(504, '2026-10-20', { location: 0 }),
					record(501, '2026-10-05'),
					record(502, '2026-10-01'),
					record(503, '2026-10-08', { location: 2 }),
					// Recommended for the exam is not an exam.
					record(505, '2026-10-21', { location: null, otsStatus: 3 }),
					// Left out: exams, another facility's, and before the request.
					record(506, '2026-10-22', { otsStatus: 1 }),
					record(507, '2026-10-23', { otsStatus: 2 }),
					record(508, '2026-10-24', { facility: 'ZAU' }),
					record(509, '2026-08-31')
				]
			});
			expect(steps.map((s) => `${s.key}:${s.state}`).slice(2, 8)).toEqual([
				'record:502:note',
				'lesson:a:done',
				'record:503:note',
				'record:504:note',
				'record:505:note',
				'plan:p2:current'
			]);
			expect(steps[2]).toEqual({
				key: 'record:502',
				label: 'Network monitoring',
				state: 'note',
				said: null,
				date: '2026-10-01',
				detail: null,
				link: { href: '/records/502', text: 'View' }
			});
			expect(steps.slice(4, 7).map((s) => s.label)).toEqual([
				'Training record',
				'Training record',
				'Training record'
			]);
		});

		it('leaves those lines out, and nothing else, when VATUSA can’t be read', () => {
			expect(
				shape({ plans: PLANS, lessons: [filed], passed: ['p1'], nextPlanId: 'p2', records: null })
			).toEqual([
				'waitlist:done',
				'teacher:done',
				'lesson:a:done',
				'plan:p2:current',
				'plan:p3:upcoming',
				'exam:upcoming',
				'complete:upcoming'
			]);
		});

		it('gives none with one Training step', () => {
			expect(shape({ records: [record(502, '2026-10-01')] })).toEqual([
				'waitlist:done',
				'teacher:done',
				'training:current',
				'exam:upcoming',
				'complete:upcoming'
			]);
		});
	});

	it('after Needs CATP the lessons stay listed', () => {
		expect(
			shape({ status: 'needs-catp', plans: PLANS, lessons: LESSONS, passed: ['p1', 'p2'] })
		).toEqual([
			'waitlist:done',
			'teacher:done',
			'lesson:a:done',
			'lesson:b:unmet',
			'lesson:c:done',
			'lesson:d:note',
			'plan:p3:upcoming',
			'catp:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
	});
});
