import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { syncStateTable } from '$lib/db/schema/sync-state';
import type { ActivityEvent } from '$lib/activity';
import { logOnRequest } from '$lib/server/activity';
import { syncMembers } from '$lib/server/discord/larry';
import { resolveJiraConfig, type JiraConfig } from '$lib/server/jira/client';
import { fetchEnrollmentIssue, searchEnrollmentIssues } from '$lib/server/jira/issues';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { toFacilityDate, updateIssueFields } from '$lib/server/jira/progress';
import {
	fieldsForMove,
	isStale,
	parseJiraTimestamp,
	resolveStatusUpdate,
	type CardMove,
	type JiraStatusIssue
} from '$lib/server/jira/status';
import { isGradesheetsOn } from '$lib/server/courses/gradesheets';
import { deleteClosedDrafts } from '$lib/server/lessons/drafts';
import {
	identityReads,
	readTeachers,
	type IdentityReads,
	type TeachersRead
} from '$lib/server/teachers/initials';
import { clearAllowedExaminers } from './examiners';
import { heldCidAfter } from './held-cids';
import { forgetShares } from './training-share';
import {
	gradesheetsEndedOnAfter,
	isFirstAssignment,
	keepOwedEdition,
	teacherAssignedOnAfter
} from './edition';

/**
 * Keeps `enrollments.status`, `teacher` and `reInstructor` in step with the TRK board.
 *
 * Two ways in, one way to write:
 *
 * - `sweepEnrollmentStatuses()` runs on the 10-minute cron and is the source of
 *   truth. It catches everything the webhook misses — deliveries Jira gave up
 *   on, changes made before the webhook existed, the first backfill.
 * - The Jira webhook applies the delivered issue directly, so a student sees
 *   "In training" within seconds rather than minutes.
 *
 * Both end in `applyIssueMove()`, which orders every write by when that state
 * was true in Jira, so the two can arrive in any order. See
 * decisions/0014-enrollment-status-from-jira.md
 *
 * The same write keeps the day a teacher was assigned and the day gradesheets
 * ended, and marks a request as owed its course's edition: see `./edition.ts`.
 */

export type ApplyOutcome =
	/** Status, teacher or rating-exam instructor changed. */
	| 'updated'
	/** Read, and already matched. */
	| 'unchanged'
	/**
	 * No row holds this key yet — an issue filed by hand on the board. Left for
	 * `importBoardIssues()`, the one place rows are created from Jira.
	 */
	| 'no-row'
	/** The student withdrew here; Jira does not get to reopen it. */
	| 'withdrawn-locally'
	/** A status name we do not recognise. Logged, row left alone. */
	| 'unknown-status'
	/** Older than the state already applied — an out-of-order delivery. */
	| 'stale';

export type AppliedMove = {
	outcome: ApplyOutcome;
	moved: CardMove | null;
	/** The student's CID, when their status or teacher changed. */
	regrouped: string | null;
	/**
	 * The request's id, when this write marked it as owed its course's edition:
	 * the caller keeps it (`keepOwedEdition()`).
	 */
	owesEdition: string | null;
};

/**
 * Write one issue's status onto its enrollment row.
 *
 * `observedAt` is when this state of the issue was true: the webhook's event
 * time, or the issue's `updated` from a read. A state older than the one
 * already applied is refused (`isStale()`), so the order deliveries and sweeps
 * arrive in cannot roll a status back.
 *
 * **A row the student withdrew here is never touched.** Withdrawing stamps
 * `withdrawnAt` first and moves the Jira issue second; if that transition
 * failed, Jira still says Waitlist, and trusting it would put back into the
 * queue someone who asked to leave it.
 *
 * `moved` is set for the one write that took our row from one status to
 * another — so each move is reported once, however many deliveries and sweeps
 * describe it. It is what the card's dates are stamped from: see
 * `dateCardMove()`.
 *
 * `regrouped` is the student's CID when this write changed the status or the
 * teacher, which can change the groups they are in: the caller tells larry
 * (`syncMembers`), once for everything it applied.
 *
 * `owesEdition` is the request's id when this write is the first to read the
 * card as In Training with a teacher (`isFirstAssignment()`) and the course is
 * switched on for gradesheets now: the write marks the request as owed the
 * edition, and the caller keeps it (`keepOwedEdition()`), or the `owed
 * editions` job does.
 *
 * The same write keeps the CID held behind each name in step with the card
 * (`heldCidAfter()`): cleared with the name, kept while the card shows what
 * was held for, and a value this app didn't write resolved to the one active
 * teacher it means. `reads` is identity, asked only for a name that needs it;
 * with none, no pair is resolved.
 */
export async function applyIssueMove(
	db: Database,
	issue: JiraStatusIssue,
	observedAt: Date | null,
	now = new Date(),
	reads: IdentityReads | null = null
): Promise<AppliedMove> {
	// Read once, and only for a card whose name can't be settled without it.
	let teachersRead: Promise<TeachersRead> | undefined;
	const teachers = reads ? () => (teachersRead ??= readTeachers(db, reads)) : null;

	const settled = (outcome: ApplyOutcome) => ({
		outcome,
		moved: null,
		regrouped: null,
		owesEdition: null
	});
	const resolution = resolveStatusUpdate(issue);

	if (resolution.action === 'unknown-status') {
		console.warn(
			'[training-tools] unrecognised TRK status',
			JSON.stringify({ issue: issue.key, status: resolution.statusName })
		);
		return settled('unknown-status');
	}

	const { status, teacher, reInstructor, vatusaAssignedOn, vatusaCompletedOn, reFailedOn } =
		resolution.update;
	const cardAvailability = resolution.update.availability;
	const cardContact = resolution.update.notificationPreference;
	const read = { status, teacher };
	const today = toFacilityDate(now);

	// Compare-and-set. Two deliveries handled at once both read the row before
	// either writes, so each write is conditional on the row still holding the
	// `jiraUpdatedAt` it was checked against. The loser re-reads: if it was the
	// older state it is now stale and stops; if it was the newer one it applies
	// on top. Either way the newest state wins, whatever order they finish in.
	for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
		const row = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.jiraIssueKey, issue.key)
		});

		if (!row) return settled('no-row');
		if (row.withdrawnAt) return settled('withdrawn-locally');
		if (isStale(row.jiraUpdatedAt, observedAt)) return settled('stale');

		// The card's availability, when it has one: most cards were filed by hand
		// and never came through our form, so the card is the only place it is.
		// An empty card never erases what a student told us here.
		const availability = cardAvailability ?? row.availability;
		// Likewise the card's contact option, when it holds one we know.
		const notificationPreference = cardContact ?? row.notificationPreference;

		const teacherAssignedOn = teacherAssignedOnAfter(
			row,
			read,
			resolution.update.teacherAssignedOn,
			today
		);
		const gradesheetsEndedOn = gradesheetsEndedOnAfter(row, read, today);
		// Asked only at the one read that could keep an edition, so the switch is
		// what it is at that moment.
		const owes = isFirstAssignment(row, read) && (await isGradesheetsOn(db, row.course));
		const editionOwedAt = owes ? now : row.editionOwedAt;
		const teacherCid = await heldCidAfter(teacher, row.teacher, row.teacherCid, teachers);
		const reInstructorCid = await heldCidAfter(
			reInstructor,
			row.reInstructor,
			row.reInstructorCid,
			teachers
		);

		const changed =
			owes ||
			row.teacherCid !== teacherCid ||
			row.reInstructorCid !== reInstructorCid ||
			row.teacherAssignedOn !== teacherAssignedOn ||
			row.gradesheetsEndedOn !== gradesheetsEndedOn ||
			row.availability !== availability ||
			row.notificationPreference !== notificationPreference ||
			row.status !== status ||
			row.teacher !== teacher ||
			row.reInstructor !== reInstructor ||
			row.vatusaAssignedOn !== vatusaAssignedOn ||
			row.vatusaCompletedOn !== vatusaCompletedOn ||
			row.reFailedOn !== reFailedOn;
		const jiraUpdatedAt = observedAt ?? row.jiraUpdatedAt;

		const written = await db
			.update(enrollmentsTable)
			.set(
				changed
					? {
							status,
							teacher,
							teacherCid,
							reInstructor,
							reInstructorCid,
							availability,
							notificationPreference,
							vatusaAssignedOn,
							vatusaCompletedOn,
							reFailedOn,
							teacherAssignedOn,
							gradesheetsEndedOn,
							editionOwedAt,
							jiraUpdatedAt,
							jiraStatusSyncedAt: now,
							updatedAt: now,
							// Only a write that changes `status` says when it was entered, and
							// forgets the CTRS record the TA were told about at the old one.
							...(row.status !== status ? { statusSince: observedAt ?? now, ctrsNotice: null } : {})
						}
					: { jiraUpdatedAt, jiraStatusSyncedAt: now }
			)
			.where(
				and(
					eq(enrollmentsTable.id, row.id),
					row.jiraUpdatedAt
						? eq(enrollmentsTable.jiraUpdatedAt, row.jiraUpdatedAt)
						: isNull(enrollmentsTable.jiraUpdatedAt),
					// A step here holds a CID outside this compare-and-set
					// (`./held-cids.ts`): one held since the row was read is read again.
					row.teacherCid
						? eq(enrollmentsTable.teacherCid, row.teacherCid)
						: isNull(enrollmentsTable.teacherCid),
					row.reInstructorCid
						? eq(enrollmentsTable.reInstructorCid, row.reInstructorCid)
						: isNull(enrollmentsTable.reInstructorCid)
				)
			)
			.returning({ id: enrollmentsTable.id });

		if (written.length > 0) {
			// A card read back as closed for good takes its lesson drafts with it;
			// a roster removal in the making keeps them (see `deleteClosedDrafts()`).
			if (row.status !== status) await deleteClosedDrafts(db, row.id);
			// For audit, what the card came to hold: under whoever took the step
			// here, or nobody when it was changed in Jira.
			const log = (event: ActivityEvent, more: { from?: string | null; to?: string | null } = {}) =>
				logOnRequest(db, row, event, { ...more, at: now });
			if (row.status !== status) await log('request.status', { from: row.status, to: status });
			if ((row.teacher ?? null) !== (teacher ?? null)) {
				await log('request.teacher', { from: row.teacher ?? null, to: teacher ?? null });
			}
			if (vatusaAssignedOn && row.vatusaAssignedOn !== vatusaAssignedOn) {
				await log('request.vatusa-assigned');
			}
			if (vatusaCompletedOn && row.vatusaCompletedOn !== vatusaCompletedOn) {
				await log('request.vatusa-completed');
			}
			if (reFailedOn && row.reFailedOn !== reFailedOn) await log('request.exam-failed');
			// The 40% rule's saved shares, and a training admin's allowed examiners, are
			// for the exam: they go when the card leaves it.
			if (row.status === 'rating-exam' && status !== 'rating-exam') {
				await forgetShares(db, row.id);
				await clearAllowedExaminers(db, row.id);
			}
			return {
				outcome: changed ? 'updated' : 'unchanged',
				moved: row.status !== status ? { from: row.status, to: status } : null,
				regrouped: row.status !== status || row.teacher !== teacher ? row.cid : null,
				owesEdition: owes ? row.id : null
			};
		}
	}

	// Still contended after every attempt. Leave it: the next sweep re-reads the
	// issue and applies whatever is newest.
	console.warn('[training-tools] enrollment status write kept losing a race', issue.key);
	return settled('stale');
}

/**
 * Stamp the fields a card's move calls for (`fieldsForMove()`): its dates,
 * with the day it was seen, and the exam count.
 *
 * Driven by the move, not by what made it: a step taken here, a card dragged on
 * the board and a transition made by a script are stamped alike. Called wherever
 * a card is read — the webhook, the sweep, and the read-back after a step here
 * — so a move is stamped within seconds, and one the webhook missed within
 * ten minutes. One write per move. Never throws: a write that failed is logged
 * and not retried (the move has been consumed), and is not a reason to fail the
 * read that found the move.
 */
export async function dateCardMove(
	env: Partial<Env> | undefined,
	issue: JiraStatusIssue,
	moved: CardMove | null,
	now = new Date()
): Promise<void> {
	const fields = fieldsForMove(moved, issue, toFacilityDate(now));
	if (Object.keys(fields).length === 0) return;

	const config = resolveJiraConfig(env);
	if (!config) return;

	const what = JSON.stringify({ issue: issue.key, ...moved, fields });
	try {
		await updateIssueFields(config, issue.key, fields);
		console.log('[training-tools] dated card', what);
	} catch (err) {
		console.error('[training-tools] could not date card', what, err);
	}
}

/** Attempts before a contended write gives up and leaves it to the sweep. */
const MAX_WRITE_ATTEMPTS = 3;

export type SyncIssueResult =
	{ ok: true; outcome: ApplyOutcome | 'issue-gone' } | { ok: false; reason: 'jira-not-configured' };

/**
 * Re-read one issue from Jira and apply it.
 *
 * The webhook's fallback, for a delivery whose body carries no status (for
 * example if "Exclude body" is ever ticked on the webhook). Ordered by the
 * issue's own `updated`. Throws on a Jira failure, so the webhook can answer
 * 5xx and Jira retries.
 */
export async function syncEnrollmentIssue(
	db: Database,
	env: Partial<Env> | undefined,
	issueKey: string,
	now = new Date(),
	reads: IdentityReads = identityReads(env)
): Promise<SyncIssueResult> {
	const config = resolveJiraConfig(env);
	if (!config) return { ok: false, reason: 'jira-not-configured' };

	const issue = await fetchEnrollmentIssue(config, issueKey);
	if (!issue) return { ok: true, outcome: 'issue-gone' };

	const { outcome, moved, regrouped, owesEdition } = await applyIssueMove(
		db,
		issue,
		parseJiraTimestamp(issue.fields?.updated),
		now,
		reads
	);
	await dateCardMove(env, issue, moved, now);
	await keepOwedEdition(env, db, owesEdition, now);
	if (regrouped) await syncMembers(env, [regrouped]);

	return { ok: true, outcome };
}

/** `sync_state` key for the sweep's cursor. */
export const SWEEP_CURSOR_KEY = 'jira-status-sweep';

/**
 * Re-read a few minutes before the cursor, so an update Jira indexed a moment
 * after we last searched is not skipped. Costs a handful of re-reads; applying
 * an unchanged issue is a no-op.
 */
const CURSOR_OVERLAP_MINUTES = 5;

export type SweepResult = {
	/** Issues Jira returned. */
	read: number;
	updated: number;
	/** True on the first run, or if the cursor was lost: read every issue. */
	full: boolean;
	/** False when the page cap was hit; the cursor was left alone. */
	complete: boolean;
	skipped?: 'jira-not-configured';
};

async function readCursor(db: Database): Promise<Date | null> {
	const row = await db.query.syncStateTable.findFirst({
		where: eq(syncStateTable.key, SWEEP_CURSOR_KEY)
	});
	return row?.cursorAt ?? null;
}

async function writeCursor(db: Database, cursorAt: Date): Promise<void> {
	await db
		.insert(syncStateTable)
		.values({ key: SWEEP_CURSOR_KEY, cursorAt })
		.onConflictDoUpdate({ target: syncStateTable.key, set: { cursorAt } });
}

/** Minutes of history to ask Jira for, or null for everything. */
export function sweepWindowMinutes(cursor: Date | null, now: Date): number | null {
	if (!cursor) return null;
	const elapsed = Math.max(0, now.getTime() - cursor.getTime()) / 60_000;
	return Math.ceil(elapsed) + CURSOR_OVERLAP_MINUTES;
}

/**
 * Pull every TRK change since the last successful sweep.
 *
 * One or two Jira requests per run regardless of roster size, and **no
 * `IN (...)` over issue keys or CIDs** — each issue is written by its own
 * statement, so D1's 100-parameter limit cannot bite.
 *
 * The cursor only moves after every issue in the window has been applied. A
 * sweep that throws halfway leaves it where it was, and the next run re-reads
 * the same window.
 */
export async function sweepEnrollmentStatuses(
	db: Database,
	env: Partial<Env> | undefined,
	now = new Date()
): Promise<SweepResult> {
	const config: JiraConfig | null = resolveJiraConfig(env);
	if (!config) {
		return { read: 0, updated: 0, full: false, complete: true, skipped: 'jira-not-configured' };
	}

	const cursor = await readCursor(db);
	const window = sweepWindowMinutes(cursor, now);
	const { issues, complete } = await searchEnrollmentIssues(config, window);

	let updated = 0;
	const regrouped: string[] = [];
	// One set of reads of identity for the run, asked only if a card needs it.
	const reads = identityReads(env);
	for (const issue of issues) {
		const observedAt = parseJiraTimestamp(issue.fields?.updated);
		const applied = await applyIssueMove(db, issue, observedAt, now, reads);
		if (applied.outcome === 'updated') updated += 1;
		if (applied.regrouped) regrouped.push(applied.regrouped);
		await dateCardMove(env, issue, applied.moved, now);
		await keepOwedEdition(env, db, applied.owesEdition, now);
	}
	await syncMembers(env, regrouped);

	if (complete) await writeCursor(db, now);

	return { read: issues.length, updated, full: window === null, complete };
}
