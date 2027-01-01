import { describe, expect, it } from 'vitest';
import { healthSummary, summaryTitle } from './health';

describe('healthSummary', () => {
	it('has no lines when nothing needs a training admin, so the page shows its empty state', () => {
		expect(
			healthSummary({
				held: 0,
				stuck: 0,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: false
			})
		).toEqual([]);
	});

	it('counts the dropdowns as one line linking their panel, after the others', () => {
		expect(
			healthSummary({
				held: 6,
				stuck: 2,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: true
			}).map((line) => line.href)
		).toEqual(['#hold', '#requests', '#dropdowns']);
		expect(
			healthSummary({
				held: 0,
				stuck: 0,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: true
			})
		).toEqual([{ href: '#dropdowns', text: 'TRK’s teacher dropdowns need changing by hand.' }]);
	});

	it('links each line to its panel, in the panels’ order', () => {
		expect(
			healthSummary({
				held: 6,
				stuck: 2,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: false
			})
		).toEqual([
			{ href: '#hold', text: 'A roster change is held: 6 members VATUSA no longer lists.' },
			{
				href: '#requests',
				text: '2 requests have not reached the TRK board and are no longer being retried.'
			}
		]);
	});

	it('has a line only for a panel with rows', () => {
		expect(
			healthSummary({
				held: 0,
				stuck: 1,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: false
			})
		).toEqual([
			{
				href: '#requests',
				text: '1 request has not reached the TRK board and is no longer being retried.'
			}
		]);
		expect(
			healthSummary({
				held: 7,
				stuck: 0,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: false
			})
		).toEqual([
			{ href: '#hold', text: 'A roster change is held: 7 members VATUSA no longer lists.' }
		]);
	});
});

describe('healthSummary, gradesheets not on VATUSA', () => {
	it('has one line for the panel, however many gradesheets it lists', () => {
		expect(
			healthSummary({
				held: 0,
				stuck: 0,
				unfiled: 1,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: false
			})
		).toEqual([{ href: '#gradesheets', text: '1 gradesheet is not on VATUSA.' }]);
		expect(
			healthSummary({
				held: 0,
				stuck: 0,
				unfiled: 3,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: false
			})
		).toEqual([{ href: '#gradesheets', text: '3 gradesheets are not on VATUSA.' }]);
	});

	it('sits after the requests and before the dropdowns, as its panel does', () => {
		expect(
			healthSummary({
				held: 6,
				stuck: 2,
				unfiled: 1,
				corrections: 0,
				deletes: 0,
				cardMoves: 0,
				dropdowns: true
			}).map((line) => line.href)
		).toEqual(['#hold', '#requests', '#gradesheets', '#dropdowns']);
	});
});

describe('healthSummary, card moves Jira refused', () => {
	it('has one line for the panel, however many moves it lists', () => {
		expect(
			healthSummary({
				held: 0,
				stuck: 0,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 1,
				dropdowns: false
			})
		).toEqual([{ href: '#card-moves', text: '1 card move Jira refused.' }]);
		expect(
			healthSummary({
				held: 0,
				stuck: 0,
				unfiled: 0,
				corrections: 0,
				deletes: 0,
				cardMoves: 3,
				dropdowns: false
			})
		).toEqual([{ href: '#card-moves', text: '3 card moves Jira refused.' }]);
	});

	it('sits after the gradesheets and before the dropdowns, as its panel does, each panel once', () => {
		expect(
			healthSummary({
				held: 6,
				stuck: 2,
				unfiled: 1,
				corrections: 0,
				deletes: 0,
				cardMoves: 2,
				dropdowns: true
			}).map((line) => line.href)
		).toEqual(['#hold', '#requests', '#gradesheets', '#card-moves', '#dropdowns']);
	});
});

describe('healthSummary, corrections and deletes VATUSA is behind on', () => {
	const none = { held: 0, stuck: 0, unfiled: 0, cardMoves: 0, dropdowns: false };

	it('has one line for each panel, however many it lists', () => {
		expect(healthSummary({ ...none, corrections: 1, deletes: 0 })).toEqual([
			{ href: '#corrections', text: '1 correction is not on VATUSA.' }
		]);
		expect(healthSummary({ ...none, corrections: 0, deletes: 2 })).toEqual([
			{ href: '#deletes', text: '2 voided gradesheets are still on VATUSA.' }
		]);
	});

	it('sit after the gradesheets and before the card moves, as their panels do', () => {
		expect(
			healthSummary({ ...none, unfiled: 1, corrections: 1, deletes: 1, cardMoves: 1 }).map(
				(line) => line.href
			)
		).toEqual(['#gradesheets', '#corrections', '#deletes', '#card-moves']);
	});
});

describe('summaryTitle', () => {
	it('counts the lines', () => {
		expect(summaryTitle(1)).toBe('1 thing needs you');
		expect(summaryTitle(2)).toBe('2 things need you');
	});
});
