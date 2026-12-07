import { describe, expect, it } from 'vitest';
import { formatDate, formatCardDate } from './format';

// Midday UTC, so the calendar date is the same in any timezone the suite runs in.
const date = new Date('2026-10-02T12:00:00Z');

describe('formatDate', () => {
	it('is short by default', () => {
		expect(formatDate(date)).toBe('10/2/2026');
	});

	it('spells the month out when asked', () => {
		expect(formatDate(date, 'long')).toBe('October 2, 2026');
	});

	// Dates cross the wire as strings once a load's data has been serialised.
	it('accepts what a Date serialises to', () => {
		expect(formatDate(date.toISOString())).toBe('10/2/2026');
		expect(formatDate(date.getTime())).toBe('10/2/2026');
	});
});

describe('formatCardDate', () => {
	// A card's date has no time or zone, so it must come out as the same day.
	it('shows a card date as that day, like every other date', () => {
		expect(formatCardDate('2026-10-05')).toBe('10/5/2026');
		expect(formatCardDate('2026-01-01', 'long')).toBe('January 1, 2026');
	});
});
