import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { getHeldCredentials } from '$lib/server/certifications';
import { ownStanding, type OwnStanding } from '$lib/own-standing';

/**
 * A student's standing, decided by `ownStanding()`: the request open to them,
 * and what counts as held. Every request of theirs is read, not only the open
 * ones, so that the one function decides; a member has a handful, and the
 * query binds one parameter.
 *
 * For the student's own side, and for whatever enrols a student on their
 * behalf: "no open request" is `open === null` here, never a status list.
 * Staff screens, sync and the audit queue do not ask this: to them a request at
 * Audit is still open (decisions/0050).
 */
export async function getStanding(db: Database, cid: string): Promise<OwnStanding<Enrollment>> {
	const [requests, held] = await Promise.all([
		db.select().from(enrollmentsTable).where(eq(enrollmentsTable.cid, cid)),
		getHeldCredentials(db, cid)
	]);
	return ownStanding({ requests, held: held.map((row) => row.code) });
}

const remembered = new WeakMap<App.Locals, Promise<OwnStanding<Enrollment>>>();

/**
 * The signed-in member's own standing (`getStanding()`), read at most once per
 * request, as the header and the page beneath both ask and their loads run side
 * by side; the map is weak and `locals` new every time, so nothing outlives the
 * request. An action that opens or closes a request redirects afterwards, so no
 * load renders from a stale answer.
 */
export function getOwnStanding(locals: App.Locals): Promise<OwnStanding<Enrollment>> {
	const cid = locals.session?.user.cid;
	if (!cid) return Promise.resolve({ open: null, held: [], heldForNext: [], finished: null });

	let pending = remembered.get(locals);
	if (!pending) {
		pending = getStanding(locals.db, cid);
		remembered.set(locals, pending);
	}
	return pending;
}
