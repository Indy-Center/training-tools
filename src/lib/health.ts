/**
 * The summary at the top of `/admin` (Health): one line for each panel that
 * shows, in the panels' order, each a link to its panel's `id`. Client-safe
 * and pure, so the words and the order are testable without a component.
 *
 * A panel added to Health adds its count here and its line in the same place
 * it sits on the page.
 */

export type HealthCounts = {
	/** Members a held roster change would remove; 0 with no hold. */
	held: number;
	/** Requests the cron has stopped retrying. */
	stuck: number;
	/** Gradesheets not on VATUSA that need a training admin: one line, whatever the count. */
	unfiled: number;
	/** Corrections VATUSA hasn't taken an hour on. */
	corrections: number;
	/** Voided gradesheets whose record VATUSA still holds an hour on. */
	deletes: number;
	/** Card moves Jira has refused for an hour: one line, whatever the count. */
	cardMoves: number;
	/** TRK's teacher dropdowns have lines to change: one thing, however many lines. */
	dropdowns: boolean;
};

export type SummaryLine = { href: string; text: string };

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** The summary's lines, in panel order; none when nothing needs a training admin. */
export function healthSummary({
	held,
	stuck,
	unfiled,
	corrections,
	deletes,
	cardMoves,
	dropdowns
}: HealthCounts): SummaryLine[] {
	const lines: SummaryLine[] = [];
	if (held > 0) {
		lines.push({
			href: '#hold',
			text: `A roster change is held: ${held} members VATUSA no longer lists.`
		});
	}
	if (stuck > 0) {
		lines.push({
			href: '#requests',
			text: `${stuck} ${plural(stuck, 'request has', 'requests have')} not reached the TRK board and ${plural(stuck, 'is', 'are')} no longer being retried.`
		});
	}
	if (unfiled > 0) {
		lines.push({
			href: '#gradesheets',
			text: `${unfiled} ${plural(unfiled, 'gradesheet is', 'gradesheets are')} not on VATUSA.`
		});
	}
	if (corrections > 0) {
		lines.push({
			href: '#corrections',
			text: `${corrections} ${plural(corrections, 'correction is', 'corrections are')} not on VATUSA.`
		});
	}
	if (deletes > 0) {
		lines.push({
			href: '#deletes',
			text: `${deletes} voided ${plural(deletes, 'gradesheet is', 'gradesheets are')} still on VATUSA.`
		});
	}
	if (cardMoves > 0) {
		lines.push({
			href: '#card-moves',
			text: `${cardMoves} ${plural(cardMoves, 'card move', 'card moves')} Jira refused.`
		});
	}
	if (dropdowns) {
		lines.push({ href: '#dropdowns', text: 'TRK’s teacher dropdowns need changing by hand.' });
	}
	return lines;
}

/** The summary's title: "1 thing needs you", "2 things need you". */
export function summaryTitle(lines: number): string {
	return `${lines} ${plural(lines, 'thing needs', 'things need')} you`;
}
