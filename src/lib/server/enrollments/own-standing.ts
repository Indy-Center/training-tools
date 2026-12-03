import { eq } from 'drizzle-orm';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { getHeldCredentials } from '$lib/server/certifications';
import { ownStanding, type OwnStanding } from '$lib/own-standing';

const remembered = new WeakMap<App.Locals, Promise<OwnStanding<Enrollment>>>();

/**
 * The signed-in member's own standing, decided by `ownStanding()`: the request
 * open to them, and what counts as held. Read at most once per request, as the
 * header and the page beneath both ask and their loads run side by side; the
 * map is weak and `locals` new every time, so nothing outlives the request.
 *
 * Every request of theirs is read, not only the open ones, so that the one
 * function decides; a member has a handful. An action that opens or closes a
 * request redirects afterwards, so no load renders from a stale answer.
 *
 * Staff screens, sync and the audit queue do not ask this: to them a request at
 * Audit is still open (decisions/0050).
 */
export function getOwnStanding(locals: App.Locals): Promise<OwnStanding<Enrollment>> {
	const cid = locals.session?.user.cid;
	if (!cid) return Promise.resolve({ open: null, held: [], heldForNext: [] });

	let pending = remembered.get(locals);
	if (!pending) {
		pending = Promise.all([
			locals.db.select().from(enrollmentsTable).where(eq(enrollmentsTable.cid, cid)),
			getHeldCredentials(locals.db, cid)
		]).then(([requests, held]) => ownStanding({ requests, held: held.map((row) => row.code) }));
		remembered.set(locals, pending);
	}
	return pending;
}
