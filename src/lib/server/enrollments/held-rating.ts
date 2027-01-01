import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { rosterMembersTable } from '$lib/db/schema/roster';

/**
 * The VATSIM rating a student holds, as the end of a course reads it
 * (`holdsExamRating()` in `$lib/course-completion`): the rating id on their
 * active row of the roster mirror. Null for someone not on the active roster,
 * and when the row can't be read; either way the course ends in its exam as
 * it would for someone without the rating.
 *
 * Read when a step is taken and never stored, so a student who earns the
 * rating later is treated as holding it from then on.
 */
export async function heldRating(db: Database, cid: string): Promise<number | null> {
	try {
		const [row] = await db
			.select({ rating: rosterMembersTable.rating })
			.from(rosterMembersTable)
			.where(and(eq(rosterMembersTable.cid, cid), isNull(rosterMembersTable.removedAt)))
			.limit(1);
		return row?.rating ?? null;
	} catch (err) {
		console.error('[training-tools] could not read the roster rating of', cid, err);
		return null;
	}
}

/**
 * `heldRating()` for a list of students, by CID: the whole active roster in
 * one read, since an `IN (...)` over a facility's CIDs passes D1's 100 bound
 * parameters. A CID it lacks holds nothing.
 */
export async function heldRatings(db: Database): Promise<Map<string, number>> {
	try {
		const rows = await db
			.select({ cid: rosterMembersTable.cid, rating: rosterMembersTable.rating })
			.from(rosterMembersTable)
			.where(isNull(rosterMembersTable.removedAt));
		return new Map(rows.map((row) => [row.cid, row.rating]));
	} catch (err) {
		console.error('[training-tools] could not read the roster ratings', err);
		return new Map();
	}
}
