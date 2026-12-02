import { describe, expect, it } from 'vitest';
import { healthSummary, summaryTitle } from './health';

describe('healthSummary', () => {
	it('has no lines when nothing needs a training admin, so the page shows its empty state', () => {
		expect(healthSummary({ held: 0, stuck: 0 })).toEqual([]);
	});

	it('links each line to its panel, in the panels’ order', () => {
		expect(healthSummary({ held: 6, stuck: 2 })).toEqual([
			{ href: '#hold', text: 'A roster change is held: 6 members VATUSA no longer lists.' },
			{
				href: '#requests',
				text: '2 requests have not reached the TRK board and are no longer being retried.'
			}
		]);
	});

	it('has a line only for a panel with rows', () => {
		expect(healthSummary({ held: 0, stuck: 1 })).toEqual([
			{
				href: '#requests',
				text: '1 request has not reached the TRK board and is no longer being retried.'
			}
		]);
		expect(healthSummary({ held: 7, stuck: 0 })).toEqual([
			{ href: '#hold', text: 'A roster change is held: 7 members VATUSA no longer lists.' }
		]);
	});
});

describe('summaryTitle', () => {
	it('counts the lines', () => {
		expect(summaryTitle(1)).toBe('1 thing needs you');
		expect(summaryTitle(2)).toBe('2 things need you');
	});
});
