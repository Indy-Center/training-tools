/**
 * Controller currency: whether a rostered controller met a quarter's activity
 * requirement (the roster policy's "Activity Requirements").
 *
 * Pure: the sessions, positions and facts about the member are passed in, so
 * every case is testable without a database or a network call. The reads are
 * in `$lib/server/currency`.
 */
import type { RosterMembership } from '$lib/db/schema/roster';

/** Hours on Indy positions a quarter asks for, by membership. */
export const REQUIRED_HOURS: Readonly<Record<RosterMembership, number>> = { home: 3, visit: 1 };

/** The first quarter reported, and so how far back sessions are kept. */
export const FIRST_QUARTER_ID = '2026-Q4';

/** A calendar quarter, cut at 00:00 Zulu. */
export type Quarter = {
	/** `2026-Q4`: what the page's address carries. */
	id: string;
	/** `Q4 2026` */
	label: string;
	/** Its first instant. */
	start: Date;
	/** The next quarter's first instant. */
	end: Date;
};

function quarter(year: number, number: number): Quarter {
	return {
		id: `${year}-Q${number}`,
		label: `Q${number} ${year}`,
		start: new Date(Date.UTC(year, (number - 1) * 3, 1)),
		end: new Date(Date.UTC(year, number * 3, 1))
	};
}

/** The quarter an instant falls in. */
export function quarterOf(at: Date): Quarter {
	return quarter(at.getUTCFullYear(), Math.floor(at.getUTCMonth() / 3) + 1);
}

/** The quarter an id names, or null for anything that isn't one. */
export function parseQuarter(id: string | null | undefined): Quarter | null {
	const match = /^(\d{4})-Q([1-4])$/.exec(id ?? '');
	return match ? quarter(Number(match[1]), Number(match[2])) : null;
}

/** Every quarter reported, newest first: from the first through the one `now` is in. */
export function quartersThrough(now: Date): Quarter[] {
	const first = parseQuarter(FIRST_QUARTER_ID)!;
	const quarters: Quarter[] = [];
	for (
		let q = quarterOf(now);
		q.start >= first.start;
		q = quarterOf(new Date(q.start.getTime() - 1))
	) {
		quarters.push(q);
	}
	return quarters;
}

/**
 * A callsign with its middle dropped: `IND_831_CTR` and `IND_CTR` are both
 * `IND_CTR`. Null for one with no second part (an observer's or a pilot's
 * may still have one; whether it counts is the catalogue's to say).
 */
export function positionKey(callsign: string): string | null {
	const parts = callsign.trim().toUpperCase().split('_').filter(Boolean);
	return parts.length < 2 ? null : `${parts[0]}_${parts[parts.length - 1]}`;
}

/**
 * The positions that count, from the CMS catalogue's callsigns in use: each
 * by its first and last part. Anything the catalogue lists counts, ramp
 * included; anything it doesn't (`_OBS`, `_ATIS`, another ARTCC) counts for
 * nothing.
 */
export function indyPositions(callsigns: Iterable<string>): Set<string> {
	const keys = new Set<string>();
	for (const callsign of callsigns) {
		const key = positionKey(callsign);
		if (key) keys.add(key);
	}
	return keys;
}

/** A finished session, as the report reads it. */
export type ControllingSession = { callsign: string; startedAt: Date; endedAt: Date };

/**
 * Hours on Indy positions within the quarter. A session across the boundary
 * counts only for its part inside.
 */
export function hoursInQuarter(
	sessions: Iterable<ControllingSession>,
	quarter: Quarter,
	positions: ReadonlySet<string>
): number {
	let milliseconds = 0;
	for (const session of sessions) {
		const key = positionKey(session.callsign);
		if (!key || !positions.has(key)) continue;
		const start = Math.max(session.startedAt.getTime(), quarter.start.getTime());
		const end = Math.min(session.endedAt.getTime(), quarter.end.getTime());
		if (end > start) milliseconds += end - start;
	}
	return milliseconds / 3_600_000;
}

export type StandingReason =
	/** Joined the ZID roster during the quarter, or after it. */
	| 'new'
	/** Earned their first certification during the quarter, or after it. */
	| 'newly-certified'
	/** Holds no certification and has an open training request. */
	| 'in-training'
	/** Exempted by staff, with a note. */
	| 'staff'
	/** A home controller with no certification and no open request. */
	| 'not-enrolled';

export type Standing =
	| { status: 'current' }
	| { status: 'exempt'; reason: Exclude<StandingReason, 'not-enrolled'> }
	| { status: 'not-current'; reason?: 'not-enrolled' }
	/** Their sessions have not been read yet, so nothing can be said. */
	| { status: 'unknown' };

export type StandingInput = {
	quarter: Quarter;
	membership: RosterMembership;
	/** Hours on Indy positions in the quarter; null when their sessions are unread. */
	hours: number | null;
	/** Whether they hold a certification now. */
	certified: boolean;
	/** When they were first granted a certification, if ever. */
	firstCertifiedAt: Date | null;
	/** Whether they have an open training request, at any stage. */
	openRequest: boolean;
	/** When they joined the ZID roster; null when nothing says. */
	joinedAt: Date | null;
	/** Whether staff have exempted them. */
	exempted: boolean;
};

/**
 * Where a member stands for a quarter.
 *
 * Enough hours is current whatever else is true. Short of them, the first
 * exemption that applies is the answer: staff's, then new to the roster, then
 * in training without a certification, then newly certified.
 */
export function standingFor(input: StandingInput): Standing {
	const { quarter, membership, hours } = input;
	if (hours !== null && hours >= REQUIRED_HOURS[membership]) return { status: 'current' };

	if (input.exempted) return { status: 'exempt', reason: 'staff' };
	if (input.joinedAt && input.joinedAt >= quarter.start) return { status: 'exempt', reason: 'new' };

	// Training policy 5.50: an uncertified home controller is held to their
	// training, and any open request counts as it.
	if (membership === 'home' && !input.certified) {
		return input.openRequest
			? { status: 'exempt', reason: 'in-training' }
			: { status: 'not-current', reason: 'not-enrolled' };
	}

	if (input.firstCertifiedAt && input.firstCertifiedAt >= quarter.start) {
		return { status: 'exempt', reason: 'newly-certified' };
	}

	return hours === null ? { status: 'unknown' } : { status: 'not-current' };
}

/** Hours as the report shows them: one decimal, never rounded up past what was worked. */
export function formatHours(hours: number): string {
	return (Math.floor(hours * 10 + 1e-9) / 10).toFixed(1);
}
