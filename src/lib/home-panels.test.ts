import { describe, expect, it } from 'vitest';
import { consolidationHoursText, homePanels, isNoRequestFlow, keepsOldParts } from './home-panels';

describe('keepsOldParts', () => {
	it.each([
		'waitlist',
		'in-training',
		'rating-exam',
		'needs-catp',
		'certification-update'
	] as const)('keeps them for an open request at %s', (flow) => {
		expect(keepsOldParts({ flow, offersCourse: false })).toBe(true);
	});

	it.each(['left-home-roster', 'back-on-home-roster'] as const)(
		'keeps them for a request in its restore window (%s)',
		(flow) => {
			expect(keepsOldParts({ flow, offersCourse: false })).toBe(true);
		}
	);

	it('keeps them for the enrol form', () => {
		expect(keepsOldParts({ flow: 'enroll', offersCourse: true })).toBe(true);
	});

	it('drops them for the enrol view with no course to offer: its alert follows the scheme', () => {
		expect(keepsOldParts({ flow: 'enroll', offersCourse: false })).toBe(false);
	});

	it.each([
		'consolidating',
		'extra-courses',
		'visiting-controller',
		'transfer-or-visit',
		'become-controller'
	] as const)('drops them for %s, whatever the enrol form would offer', (flow) => {
		expect(keepsOldParts({ flow, offersCourse: true })).toBe(false);
		expect(keepsOldParts({ flow, offersCourse: false })).toBe(false);
	});
});

describe('homePanels', () => {
	describe('a home controller', () => {
		it('consolidating: the hours lead, extra courses beside them', () => {
			expect(homePanels({ flow: 'consolidating', tier2Due: false })).toEqual({
				main: 'consolidating',
				side: ['extra-courses']
			});
		});

		it('enrolling: the form leads, extra courses beside it', () => {
			expect(homePanels({ flow: 'enroll', tier2Due: false })).toEqual({
				main: 'enroll',
				side: ['extra-courses']
			});
		});

		it.each(['consolidating', 'enroll'] as const)(
			'%s and due Tier 2: their own panel still leads, the offer only follows the top of the ladder',
			(flow) => {
				expect(homePanels({ flow, tier2Due: true })).toEqual({
					main: flow,
					side: ['extra-courses']
				});
			}
		);

		it('at the top of the ladder with Tier 2 held: extra courses alone, as the main panel', () => {
			expect(homePanels({ flow: 'extra-courses', tier2Due: false })).toEqual({
				main: 'extra-courses',
				side: []
			});
		});

		it('at the top of the ladder and due Tier 2: the offer leads, extra courses beside it', () => {
			expect(homePanels({ flow: 'extra-courses', tier2Due: true })).toEqual({
				main: 'tier-2',
				side: ['extra-courses']
			});
		});
	});

	describe('a visitor', () => {
		it('with Tier 2 held: the visiting panel leads, extra courses beside it', () => {
			expect(homePanels({ flow: 'visiting-controller', tier2Due: false })).toEqual({
				main: 'visiting-controller',
				side: ['extra-courses']
			});
		});

		it('due Tier 2: the offer leads, the visiting panel then extra courses beside it', () => {
			expect(homePanels({ flow: 'visiting-controller', tier2Due: true })).toEqual({
				main: 'tier-2',
				side: ['visiting-controller', 'extra-courses']
			});
		});
	});

	describe('off the roster', () => {
		it.each(['transfer-or-visit', 'become-controller'] as const)(
			'%s: its own panel, one column, no extra courses',
			(flow) => {
				expect(homePanels({ flow, tier2Due: false })).toEqual({ main: flow, side: [] });
			}
		);
	});
});

describe('isNoRequestFlow', () => {
	it('is true for the views without a request, false for a request and its restore window', () => {
		expect(isNoRequestFlow('enroll')).toBe(true);
		expect(isNoRequestFlow('become-controller')).toBe(true);
		expect(isNoRequestFlow('waitlist')).toBe(false);
		expect(isNoRequestFlow('certification-update')).toBe(false);
		expect(isNoRequestFlow('left-home-roster')).toBe(false);
		expect(isNoRequestFlow('back-on-home-roster')).toBe(false);
	});
});

describe('consolidationHoursText', () => {
	it('gives the hours logged to one decimal, of those required', () => {
		expect(consolidationHoursText({ logged: 12.44, required: 30 })).toBe('12.4 of 30 hours');
		expect(consolidationHoursText({ logged: 0, required: 50 })).toBe('0.0 of 50 hours');
	});
});
