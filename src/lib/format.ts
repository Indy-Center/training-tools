/**
 * How dates read across the app.
 *
 * The locale is fixed rather than left to the runtime: the server renders in
 * the Worker's locale and the browser in the viewer's, so an unpinned
 * `toLocaleDateString()` can render one string and hydrate to another.
 */
const LOCALE = 'en-US';

const SHORT_DATE = new Intl.DateTimeFormat(LOCALE);
const LONG_DATE = new Intl.DateTimeFormat(LOCALE, {
	year: 'numeric',
	month: 'long',
	day: 'numeric'
});

type DateInput = Date | string | number;

/** "10/2/2026", or "October 2, 2026" when `style` is `long`. */
export function formatDate(value: DateInput, style: 'short' | 'long' = 'short'): string {
	return (style === 'long' ? LONG_DATE : SHORT_DATE).format(new Date(value));
}

/**
 * A date as a TRK card holds it (`YYYY-MM-DD`, no time or zone), shown the way
 * every other date is. Read at midday UTC so no timezone can move it a day.
 */
export function formatCardDate(value: string, style: 'short' | 'long' = 'short'): string {
	return formatDate(new Date(`${value}T12:00:00Z`), style);
}

/** A real calendar date, not just the right shape: 2026-02-30 is refused. */
export function isRealDate(date: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
	const parsed = new Date(`${date}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}
