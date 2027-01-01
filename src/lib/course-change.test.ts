import { describe, expect, it } from 'vitest';
import {
	courseChangeWarnings,
	courseField,
	keepsWrittenCourse,
	writtenCourseLost
} from './course-change';
import { staffOffers, staffRefusal } from './staff-actions';

describe('keepsWrittenCourse', () => {
	it('keeps the written-course dates when both courses need the same exam, or none', () => {
		expect(keepsWrittenCourse('S-LC', 'S-LC')).toBe(true);
		expect(keepsWrittenCourse('S-GC', 'A-GC')).toBe(true);
	});

	it('loses them when the exams differ', () => {
		expect(keepsWrittenCourse('S-LC', 'T-RC')).toBe(false);
		expect(keepsWrittenCourse('T-RC', 'S-GC')).toBe(false);
		expect(keepsWrittenCourse('S-GC', 'E-RC')).toBe(false);
	});
});

describe('writtenCourseLost', () => {
	const dated = { vatusaAssignedOn: '2026-10-01', vatusaCompletedOn: null };
	const undated = { vatusaAssignedOn: null, vatusaCompletedOn: null };

	it('is true only when a date is there and the exams differ', () => {
		expect(writtenCourseLost({ course: 'S-LC', ...dated }, 'T-RC')).toBe(true);
		expect(writtenCourseLost({ course: 'S-LC', ...undated }, 'T-RC')).toBe(false);
		expect(writtenCourseLost({ course: 'S-GC', ...dated }, 'A-GC')).toBe(false);
	});

	it('counts a passed date alone', () => {
		const passed = { vatusaAssignedOn: null, vatusaCompletedOn: '2026-10-05' };
		expect(writtenCourseLost({ course: 'S-LC', ...passed }, 'T-RC')).toBe(true);
	});
});

describe('courseField', () => {
	it('is open on the waitlist, where Change course is offered', () => {
		expect(courseField({ changeCourse: true })).toEqual({ disabled: false, hint: undefined });
	});

	it('is disabled with its hint where it is not offered, or there is no row', () => {
		const locked = { disabled: true, hint: 'Cannot be changed after training has started.' };
		expect(courseField({ changeCourse: false })).toEqual(locked);
		expect(courseField(null)).toEqual(locked);
	});
});

describe('courseChangeWarnings', () => {
	const bare = {
		course: 'S-LC',
		vatusaAssignedOn: null,
		vatusaCompletedOn: null,
		placed: false,
		editionKept: false
	};

	it('warns of nothing when nothing is lost', () => {
		expect(courseChangeWarnings(bare, 'T-RC')).toEqual([]);
	});

	it('warns of the written-course dates only when the exams differ', () => {
		const dated = { ...bare, vatusaAssignedOn: '2026-10-01' };
		expect(courseChangeWarnings(dated, 'T-RC')).toEqual([
			'Their written-course dates are cleared: it has a different exam.'
		]);
		expect(courseChangeWarnings({ ...dated, course: 'S-GC' }, 'A-GC')).toEqual([]);
	});

	it('warns of a placing and of a kept edition, even when the exam is the same', () => {
		const held = { ...bare, course: 'S-GC', placed: true, editionKept: true };
		expect(courseChangeWarnings(held, 'A-GC')).toEqual([
			'Their placing is cleared, with the lessons it credited.',
			'Their kept edition of the course is cleared.'
		]);
	});

	it('lists every loss, dates first', () => {
		const all = { ...bare, vatusaCompletedOn: '2026-10-05', placed: true, editionKept: true };
		expect(courseChangeWarnings(all, 'T-RC')).toHaveLength(3);
	});
});

describe('Change course by stage', () => {
	const request = (status: string) =>
		({ status, withdrawnAt: null, editionId: null, gradesheetsEndedOn: null }) as Parameters<
			typeof staffOffers
		>[0];

	it('is offered on the waitlist alone', () => {
		expect(staffOffers(request('waitlist')).changeCourse).toBe(true);
		for (const status of ['in-training', 'rating-exam', 'needs-catp', 'certification-update']) {
			expect(staffOffers(request(status)).changeCourse).toBe(false);
		}
	});

	it('is refused elsewhere with the stage’s own words, and at Audit with Audit’s', () => {
		expect(staffRefusal('changeCourse', request('in-training'))).toEqual({
			status: 409,
			message: 'Only a student on the waitlist can change course.'
		});
		expect(staffRefusal('changeCourse', request('certification-update'))?.status).toBe(409);
		expect(staffRefusal('changeCourse', request('certification-update'))?.message).toMatch(
			/at Audit/
		);
		expect(staffRefusal('changeCourse', request('waitlist'))).toBeNull();
		expect(staffRefusal('changeCourse', request('completed'))?.status).toBe(404);
	});
});
