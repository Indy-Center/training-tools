import { describe, expect, it } from 'vitest';
import {
	formatHours,
	hoursInQuarter,
	indyPositions,
	parseQuarter,
	positionKey,
	quarterOf,
	quartersThrough,
	standingFor,
	type StandingInput
} from './currency';

const Q4 = parseQuarter('2026-Q4')!;
const POSITIONS = indyPositions(['IND_GND', 'IND_E_TWR', 'IND_83_CTR', 'CVG_RMP']);

function session(callsign: string, start: string, end: string) {
	return { callsign, startedAt: new Date(start), endedAt: new Date(end) };
}

describe('quarters', () => {
	it('cuts a calendar quarter at 00:00 Zulu', () => {
		expect(Q4.start.toISOString()).toBe('2026-10-01T00:00:00.000Z');
		expect(Q4.end.toISOString()).toBe('2027-01-01T00:00:00.000Z');
		expect(Q4.label).toBe('Q4 2026');
	});

	it('puts the last second of December in Q4 and the next in Q1', () => {
		expect(quarterOf(new Date('2026-12-31T23:59:59Z')).id).toBe('2026-Q4');
		expect(quarterOf(new Date('2027-01-01T00:00:00Z')).id).toBe('2027-Q1');
	});

	it('refuses anything that is not a quarter', () => {
		expect(parseQuarter('2026-Q5')).toBeNull();
		expect(parseQuarter('Q4 2026')).toBeNull();
		expect(parseQuarter(null)).toBeNull();
	});

	it('lists from the current quarter back to the first reported', () => {
		expect(quartersThrough(new Date('2027-05-10T00:00:00Z')).map((q) => q.id)).toEqual([
			'2027-Q2',
			'2027-Q1',
			'2026-Q4'
		]);
	});
});

describe('positionKey', () => {
	it('drops the middle of a callsign', () => {
		expect(positionKey('IND_831_CTR')).toBe('IND_CTR');
		expect(positionKey('cvg_s_app')).toBe('CVG_APP');
		expect(positionKey('IND_GND')).toBe('IND_GND');
	});

	it('has none for a callsign in one part', () => {
		expect(positionKey('N123AB')).toBeNull();
	});
});

describe('hoursInQuarter', () => {
	it('counts a catalogue position whatever its middle part, ramp included', () => {
		const hours = hoursInQuarter(
			[
				session('IND_W_TWR', '2026-10-05T00:00:00Z', '2026-10-05T01:00:00Z'),
				session('IND_I_CTR', '2026-10-06T00:00:00Z', '2026-10-06T00:30:00Z'),
				session('CVG_RMP', '2026-10-07T00:00:00Z', '2026-10-07T00:30:00Z')
			],
			Q4,
			POSITIONS
		);
		expect(hours).toBe(2);
	});

	it('counts nothing the catalogue does not list', () => {
		const hours = hoursInQuarter(
			[
				session('IND_OBS', '2026-10-05T00:00:00Z', '2026-10-05T01:00:00Z'),
				session('IND_DEP', '2026-10-05T00:00:00Z', '2026-10-05T01:00:00Z'),
				session('ATL_TWR', '2026-10-05T00:00:00Z', '2026-10-05T01:00:00Z')
			],
			Q4,
			POSITIONS
		);
		expect(hours).toBe(0);
	});

	it('counts only the part of a session inside the quarter', () => {
		const hours = hoursInQuarter(
			[
				session('IND_GND', '2026-09-30T23:00:00Z', '2026-10-01T01:00:00Z'),
				session('IND_GND', '2026-12-31T23:30:00Z', '2027-01-01T02:00:00Z'),
				session('IND_GND', '2027-01-02T00:00:00Z', '2027-01-02T05:00:00Z')
			],
			Q4,
			POSITIONS
		);
		expect(hours).toBe(1.5);
	});
});

describe('standingFor', () => {
	const certifiedHome: StandingInput = {
		quarter: Q4,
		membership: 'home',
		hours: 0,
		certified: true,
		firstCertifiedAt: new Date('2025-01-01T00:00:00Z'),
		openRequest: false,
		joinedAt: new Date('2024-01-01T00:00:00Z'),
		exempted: false
	};

	it('asks a home controller for three hours and a visitor for one', () => {
		expect(standingFor({ ...certifiedHome, hours: 2.99 })).toEqual({ status: 'not-current' });
		expect(standingFor({ ...certifiedHome, hours: 3 })).toEqual({ status: 'current' });
		expect(standingFor({ ...certifiedHome, membership: 'visit', hours: 1 })).toEqual({
			status: 'current'
		});
		expect(standingFor({ ...certifiedHome, membership: 'visit', hours: 0.9 })).toEqual({
			status: 'not-current'
		});
	});

	it('says current for enough hours even when an exemption applies', () => {
		expect(standingFor({ ...certifiedHome, hours: 5, exempted: true })).toEqual({
			status: 'current'
		});
	});

	it('exempts whoever staff exempted', () => {
		expect(standingFor({ ...certifiedHome, exempted: true })).toEqual({
			status: 'exempt',
			reason: 'staff'
		});
	});

	it('exempts a member who joined during the quarter or after it', () => {
		expect(standingFor({ ...certifiedHome, joinedAt: new Date('2026-10-01T00:00:00Z') })).toEqual({
			status: 'exempt',
			reason: 'new'
		});
		expect(standingFor({ ...certifiedHome, joinedAt: new Date('2027-01-05T00:00:00Z') })).toEqual({
			status: 'exempt',
			reason: 'new'
		});
		expect(standingFor({ ...certifiedHome, joinedAt: new Date('2026-09-30T23:59:59Z') })).toEqual({
			status: 'not-current'
		});
	});

	it('exempts an uncertified home controller with an open request, and lists one without', () => {
		const uncertified = { ...certifiedHome, certified: false, firstCertifiedAt: null };
		expect(standingFor({ ...uncertified, openRequest: true })).toEqual({
			status: 'exempt',
			reason: 'in-training'
		});
		expect(standingFor(uncertified)).toEqual({ status: 'not-current', reason: 'not-enrolled' });
	});

	it('holds a certified controller to their hours even with an open request', () => {
		expect(standingFor({ ...certifiedHome, openRequest: true })).toEqual({
			status: 'not-current'
		});
	});

	it('exempts someone first certified during the quarter', () => {
		expect(
			standingFor({ ...certifiedHome, firstCertifiedAt: new Date('2026-11-15T00:00:00Z') })
		).toEqual({ status: 'exempt', reason: 'newly-certified' });
	});

	it('cannot say while their sessions are unread', () => {
		expect(standingFor({ ...certifiedHome, hours: null })).toEqual({ status: 'unknown' });
	});
});

describe('formatHours', () => {
	it('never rounds up past what was worked', () => {
		expect(formatHours(2.99)).toBe('2.9');
		expect(formatHours(3)).toBe('3.0');
		expect(formatHours(0.3)).toBe('0.3');
	});
});
