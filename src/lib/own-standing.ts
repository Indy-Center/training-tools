/**
 * The one place that decides, for a student, which of their requests is open to
 * them and what counts as held: for `/`, the header, enrolling, Tier 2 and
 * withdrawing. Pure, like `$lib/training-flow.ts`; the server reads the rows.
 *
 * At Audit the request is closed to its student (decisions/0050): they have
 * finished, so they see the next course's view and may enrol. Staff screens,
 * sync, larry's groups, the audit queue and the read-back still see it open, so
 * `OPEN_ENROLLMENT_STATUSES` and `CLOSED_ENROLLMENT_STATUSES` stay as they are
 * and only the student's side asks this.
 */
import { CLOSED_ENROLLMENT_STATUSES, type Enrollment } from '$lib/db/schema/enrollments';
import { findCredential } from '$lib/certifications';
import { isInRestoreWindow } from '$lib/roster-removal';

export type StandingRequest = Pick<
	Enrollment,
	'id' | 'course' | 'status' | 'createdAt' | 'withdrawnAt' | 'rosterRemovedAt' | 'restoreClosedAt'
>;

export type OwnStanding<R extends StandingRequest> = {
	/** The request the student sees as theirs, or null when none is open to them. */
	open: R | null;
	/** Credential codes really held: the only ones shown to the student. */
	held: string[];
	/**
	 * What counts as held when working out the next course, whether training is
	 * finished, and Tier 2: those really held, and the credential of each course
	 * at Audit, its certification pending, held for evidence (decisions/0024)
	 * included. A held certification is an admin's gap, and must not offer the
	 * student the course they just finished.
	 */
	heldForNext: string[];
	/**
	 * The course just finished, for the line of congratulations above the next
	 * course's view: the newest request at Audit. Null while a request is open to
	 * them, which the page shows instead.
	 */
	finished: R | null;
};

/**
 * Whether one request is open to its student: not withdrawn, and neither ended
 * nor at Audit. A request in its restore window is open, paused, whatever its
 * status (decisions/0037), so they may not file another.
 */
export function isOpenToStudent(request: StandingRequest): boolean {
	if (request.withdrawnAt !== null) return false;
	if (isInRestoreWindow(request)) return true;
	return (
		!(CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(request.status) &&
		request.status !== 'certification-update'
	);
}

export function ownStanding<R extends StandingRequest>(input: {
	/** Every request of the student's, in any order. */
	requests: readonly R[];
	/** Credential codes they hold unrevoked. */
	held: readonly string[];
}): OwnStanding<R> {
	// Newest first: with two open (a card dragged off Audit by hand while a newer
	// request is in flight), the newer is the one they see.
	const newestFirst = [...input.requests].sort(
		(a, b) => b.createdAt.getTime() - a.createdAt.getTime()
	);
	const heldForNext = [...input.held];
	for (const request of input.requests) {
		if (!isAtAudit(request)) continue;
		// The credential a course earns has the course's code (`credentialChangeFor()`).
		const earns = findCredential(request.course)?.code;
		if (earns && !heldForNext.includes(earns)) heldForNext.push(earns);
	}

	const open = newestFirst.find(isOpenToStudent) ?? null;
	return {
		open,
		held: [...input.held],
		heldForNext,
		finished: open ? null : (newestFirst.find(isAtAudit) ?? null)
	};
}

/**
 * At Audit, and still live there: the audit queue's own test (`getAuditQueue()`).
 * Finished, to its student: withdrawing it is refused as such.
 */
export function isAtAudit(request: Pick<StandingRequest, 'status' | 'withdrawnAt'>): boolean {
	return request.status === 'certification-update' && request.withdrawnAt === null;
}
