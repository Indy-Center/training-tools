import { isNull } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { atcSessionChecksTable, atcSessionsTable } from '$lib/db/schema/currency';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { FIRST_QUARTER_ID, parseQuarter } from '$lib/currency';
import { fetchAtcSessionsSince } from '$lib/server/vatsim';

/**
 * How many controllers one run reads from VATSIM.
 *
 * VATSIM limits how fast its member API may be asked (a burst is answered
 * with 429), and says nowhere what the limit is, so the roster is read a few
 * at a time: at 6 a run and a run every 10 minutes, about 165 members take
 * under 5 hours, and each is read once a day after that.
 */
const MAX_LOOKUPS_PER_RUN = 6;

/** A controller is read again once their last read is this old. */
const REFRESH_AFTER_MS = 20 * 60 * 60 * 1000;

/**
 * How far before the last read the next one reaches back, so a session open
 * at the last read, and so left out of it, is found once finished.
 */
const OVERLAP_MS = 3 * 24 * 60 * 60 * 1000;

/** Five columns a row: 15 rows stay under D1's 100 bound parameters. */
const ROWS_PER_INSERT = 15;

export type CollectResult = {
	/** Controllers whose sessions were due a read at the start of the run. */
	due: number;
	read: number;
	/** Sessions not held before. */
	added: number;
	failed: number;
	/** VATSIM answered 429, so the run stopped asking. */
	rateLimited: boolean;
};

/**
 * Read rostered controllers' finished ATC sessions from VATSIM into
 * `atc_sessions`, those never read first, then the longest unread.
 *
 * A failed read leaves the controller's last-read time alone, so they stay
 * first in line. Every write is an insert that skips a session already held,
 * so a run can repeat.
 */
export async function collectAtcSessions(db: Database, now = new Date()): Promise<CollectResult> {
	// Whole tables, grouped here: no `IN (...)` over the roster (D1's 100 parameters).
	const [members, checks] = await Promise.all([
		db
			.select({ cid: rosterMembersTable.cid })
			.from(rosterMembersTable)
			.where(isNull(rosterMembersTable.removedAt)),
		db.select().from(atcSessionChecksTable)
	]);
	const checkedAt = new Map(checks.map((check) => [check.cid, check.checkedAt]));

	const due = members
		.map(({ cid }) => ({ cid, last: checkedAt.get(cid) ?? null }))
		.filter(({ last }) => !last || now.getTime() - last.getTime() >= REFRESH_AFTER_MS)
		.sort(
			(a, b) => (a.last?.getTime() ?? 0) - (b.last?.getTime() ?? 0) || (a.cid < b.cid ? -1 : 1)
		);

	const result: CollectResult = {
		due: due.length,
		read: 0,
		added: 0,
		failed: 0,
		rateLimited: false
	};
	const floor = parseQuarter(FIRST_QUARTER_ID)!.start;

	for (const { cid, last } of due.slice(0, MAX_LOOKUPS_PER_RUN)) {
		const since = last ? new Date(Math.max(floor.getTime(), last.getTime() - OVERLAP_MS)) : floor;
		const sessions = await fetchAtcSessionsSince(cid, since);

		if (sessions === 'rate-limited') {
			result.rateLimited = true;
			break;
		}
		if (sessions === null) {
			result.failed += 1;
			continue;
		}

		const rows = sessions.flatMap((session) => {
			const startedAt = new Date(session.start);
			const endedAt = new Date(session.end);
			return Number.isNaN(startedAt.getTime()) || Number.isNaN(endedAt.getTime())
				? []
				: [{ cid, connectionId: session.id, callsign: session.callsign, startedAt, endedAt }];
		});
		for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
			const added = await db
				.insert(atcSessionsTable)
				.values(rows.slice(i, i + ROWS_PER_INSERT))
				.onConflictDoNothing()
				.returning({ connectionId: atcSessionsTable.connectionId });
			result.added += added.length;
		}

		await db
			.insert(atcSessionChecksTable)
			.values({ cid, checkedAt: now })
			.onConflictDoUpdate({ target: atcSessionChecksTable.cid, set: { checkedAt: now } });
		result.read += 1;
	}

	return result;
}
