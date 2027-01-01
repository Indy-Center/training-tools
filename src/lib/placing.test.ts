import { describe, expect, it } from 'vitest';
import { isPlaceable, noEditionToPlace } from './placing';
import { staffOffers, staffRefusal, type StaffRequest } from './staff-actions';
import { fakeEdition, fakeGradePoint, fakeScale } from '$lib/testing/cms';

const request = (values: Partial<StaffRequest> = {}): StaffRequest => ({
	status: 'in-training',
	withdrawnAt: null,
	editionId: 'x-gc-v1',
	gradesheetsEndedOn: null,
	...values
});

describe('who may be placed', () => {
	it.each<[string, Partial<StaffRequest>]>([
		['in training with gradesheets', {}],
		['in training without gradesheets yet', { editionId: null }],
		['on the waitlist', { status: 'waitlist', editionId: null }]
	])('offers Place for a student %s', (_, values) => {
		expect(staffOffers(request(values)).place).toBe(true);
		expect(staffRefusal('place', request(values))).toBeNull();
	});

	it('refuses a student whose gradesheets ended, even back in training', () => {
		const ended = request({ gradesheetsEndedOn: '2026-11-02' });
		expect(staffOffers(ended).place).toBe(false);
		expect(staffRefusal('place', ended)).toEqual({
			status: 409,
			message: 'They finish on training reports after Needs CATP.'
		});
		expect(
			staffRefusal('place', request({ status: 'needs-catp', gradesheetsEndedOn: '2026-11-02' }))
		).toEqual({ status: 409, message: 'They finish on training reports after Needs CATP.' });
	});

	it('refuses a student at Rating Exam', () => {
		expect(staffOffers(request({ status: 'rating-exam' })).place).toBe(false);
		expect(staffRefusal('place', request({ status: 'rating-exam' }))).toEqual({
			status: 409,
			message: 'Place at a lesson plan is for a student on the waitlist or in training.'
		});
	});

	it('refuses at Audit and once closed, as every staff action', () => {
		expect(staffOffers(request({ status: 'certification-update' })).place).toBe(false);
		expect(staffRefusal('place', request({ status: 'certification-update' }))).toEqual({
			status: 409,
			message: 'This request is at Audit, so it can only be completed.'
		});
		for (const closed of [
			request({ status: 'completed' }),
			request({ withdrawnAt: new Date('2026-11-01T00:00:00Z') })
		]) {
			expect(staffOffers(closed).place).toBe(false);
			expect(staffRefusal('place', closed)).toEqual({
				status: 404,
				message: 'That request is no longer open. Reload the page.'
			});
		}
	});
});

describe('an edition to place on', () => {
	it('is a published edition with a number on every grade point', () => {
		expect(isPlaceable(fakeEdition())).toBe(true);
	});

	it('is not one whose scale has a point with no number, nor no edition at all', () => {
		const unnumbered = fakeScale({
			points: [fakeGradePoint(1), fakeGradePoint(2, { number: null }), fakeGradePoint(3)]
		});
		expect(isPlaceable(fakeEdition({ scale: unnumbered }))).toBe(false);
		expect(isPlaceable(null)).toBe(false);
	});

	it('says why no one can be placed, by the course’s name', () => {
		expect(noEditionToPlace('S-GC')).toBe(
			'Simple Ground Control has no published edition with a number on every grade point, so no one can be placed yet.'
		);
	});
});
