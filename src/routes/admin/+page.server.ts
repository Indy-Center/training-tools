import { fail } from '@sveltejs/kit';
import { toastFromServer } from '@indy-center/centerline-svelte';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import {
	getUnfiledEnrollments,
	MAX_JIRA_SYNC_ATTEMPTS,
	retryFiling
} from '$lib/server/enrollments';
import { cardMovesRefused } from '$lib/server/lessons/card-moves';
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import { deletesNotDone } from '$lib/server/lessons/vatusa-delete';
import { gradesheetsNotOnVatusa, gradesheetStudentNames } from '$lib/server/lessons/vatusa-filing';
import { updatesNotOnVatusa } from '$lib/server/lessons/vatusa-update';
import {
	clearRosterRelease,
	getPeople,
	readRosterHold,
	RosterHoldError,
	syncRoster,
	writeRosterRelease
} from '$lib/server/roster';
import { getStoredDropdownDrift } from '$lib/server/teachers';
import { describeDrift } from '$lib/server/teachers/notices';
import { displayName } from '$lib/user';
import type { Actions, PageServerLoad } from './$types';

/**
 * Health: what the app couldn't finish on its own and a training admin has to.
 *
 * - **A held roster change.** The sync holds back a removal too large to trust
 *   (0039); Apply now lets it apply before it does by itself.
 * - **Requests that never reached the TRK board.** The cron retries a failed
 *   filing five times and then stops, on purpose (see `reconcile.ts`). Only
 *   those past that point are here: one still inside its tries needs nobody.
 * - **Gradesheets not on VATUSA.** Those the training admins are alerted to
 *   (`gradesheetsNotOnVatusa`): still unfiled an hour after it was saved, or
 *   too long to send. One goes when it is filed or marked as a test.
 * - **Corrections not on VATUSA**, and **Voided gradesheets still on
 *   VATUSA.** A correction VATUSA hasn't taken (`updatesNotOnVatusa`), or a
 *   voided gradesheet's record it still holds (`deletesNotDone`), an hour on,
 *   as the training admins are alerted. One goes when VATUSA takes it.
 * - **Card moves Jira refused.** A gradesheet's card move Jira has refused
 *   for an hour (`cardMovesRefused`), as the training admins are alerted. One
 *   goes when the card moves or is read as no longer In Training.
 *
 * Failing jobs and unset settings are the tech team's, alerted in Discord
 * (`settings-check.ts`, `job-health.ts`), not shown here.
 *
 * Training admins only (`training:admin`), checked in the load **and** each
 * action — a form action runs before any load.
 */
export const load: PageServerLoad = async ({ locals, platform }) => {
	requireRole(locals, isTrainingAdmin);

	const now = new Date();
	const [unfiled, hold, storedDrift, notOnVatusa, refusedMoves, behind, undeleted] =
		await Promise.all([
			getUnfiledEnrollments(locals.db),
			readRosterHold(locals.db),
			getStoredDropdownDrift(locals.db),
			gradesheetsNotOnVatusa(locals.db, now),
			cardMovesRefused(locals.db, now),
			updatesNotOnVatusa(locals.db, now),
			deletesNotDone(locals.db, platform?.env, now)
		]);
	const studentName = await gradesheetStudentNames(locals.db, [
		...notOnVatusa.map(({ sheet }) => sheet),
		...behind,
		...undeleted
	]);
	/** A gradesheet VATUSA is behind on, as its row shows it. */
	const behindRow = (sheet: Gradesheet, since: Date) => ({
		id: sheet.id,
		student: { cid: sheet.cid, name: studentName(sheet) },
		plan: sheet.planCode,
		since,
		message: sheet.vatusaMessage
	});

	// TRK's dropdowns, as the lines to change by hand; null when they match or
	// have never been checked.
	const driftLines = storedDrift
		? [
				...describeDrift(storedDrift.drift.teacher).map((line) => `Teacher — ${line}`),
				...describeDrift(storedDrift.drift.reInstructor).map((line) => `RE Instructor — ${line}`)
			]
		: [];

	// Names for the held CIDs: the whole mirror, matched here, never
	// `IN (...)` over the list (D1 binds at most 100 parameters).
	const people = hold ? await getPeople(locals.db) : null;

	return {
		// A roster change the sync is holding back for being too large (0039), or
		// null. `members` are the CIDs the page shows, and the ones Apply now posts.
		rosterHold:
			hold && people
				? {
						startedAt: hold.startedAt,
						appliesAt: hold.appliesAt,
						members: hold.cids.map((cid) => ({ cid, name: people.get(cid)?.name ?? cid }))
					}
				: null,
		// Given up on: these need a person.
		stuck: unfiled
			.filter((enrollment) => enrollment.jiraSyncAttempts >= MAX_JIRA_SYNC_ATTEMPTS)
			.map((enrollment) => ({
				id: enrollment.id,
				cid: enrollment.cid,
				name: enrollment.submittedName,
				course: enrollment.course,
				createdAt: enrollment.createdAt,
				error: enrollment.jiraSyncError
			})),
		// Not on VATUSA, and alerted to the training admins: unfiled an hour after
		// it was saved, or too long to send.
		gradesheets: notOnVatusa.map(({ sheet, why }) => ({
			id: sheet.id,
			student: { cid: sheet.cid, name: studentName(sheet) },
			plan: sheet.planCode,
			startedAt: sheet.startedAt,
			why
		})),
		// Corrected an hour ago, and VATUSA's record still holds the earlier text.
		corrections: behind.map((sheet) => behindRow(sheet, sheet.vatusaUpdateSince!)),
		// Voided an hour ago, and VATUSA still holds the record.
		deletes: undeleted.map((sheet) => behindRow(sheet, sheet.voidedAt!)),
		// Refused by Jira for an hour, and alerted to the training admins.
		cardMoves: refusedMoves.map((move) => ({
			id: move.sheet.id,
			student: move.student,
			issueKey: move.issueKey,
			to: move.to,
			plan: move.sheet.planCode,
			since: move.since,
			message: move.message
		})),
		maxAttempts: MAX_JIRA_SYNC_ATTEMPTS,
		dropdowns:
			storedDrift && driftLines.length > 0
				? { lines: driftLines, checkedAt: storedDrift.checkedAt }
				: null
	};
};

export const actions: Actions = {
	/**
	 * Named, like every action in this app — a `default` beside a named action
	 * breaks every POST to the route. `actions.test.ts` pins it.
	 */
	retry: async ({ locals, request, platform, cookies }) => {
		const session = requireRole(locals, isTrainingAdmin);

		const data = await request.formData();
		const id = data.get('id');
		if (typeof id !== 'string' || !id) {
			return fail(400, { retryError: 'Could not work out which request to retry.' });
		}

		const outcome = await retryFiling(locals.db, platform?.env, id);

		console.log(
			'[training-tools] admin retried filing',
			JSON.stringify({
				enrollment: id,
				by: session.user.cid,
				name: displayName(session.user),
				outcome
			})
		);

		if (outcome === 'not-unfiled') {
			return fail(409, { retryError: 'That request is already on the board, or was withdrawn.' });
		}
		if (outcome === 'failed') {
			// The row now holds Jira's answer, and the page reloads to show it.
			return fail(502, {
				retryError:
					'Jira refused it again. The reason is shown on the request below; it is back in the queue and will be retried.'
			});
		}

		toastFromServer(cookies, 'success', 'Filed on the board.');
	},

	/**
	 * Lets a held roster removal (0039) apply now. Posts the CIDs the page
	 * showed; the sync applies it only if they cover everyone missing now.
	 */
	applyRosterHold: async ({ locals, request, platform, cookies }) => {
		const session = requireRole(locals, isTrainingAdmin);

		const data = await request.formData();
		const shown = data.getAll('cid').filter((cid): cid is string => typeof cid === 'string');

		if (!(await readRosterHold(locals.db))) {
			return fail(409, { holdError: "There's no held roster change any more." });
		}

		await writeRosterRelease(locals.db, shown);

		try {
			const result = await syncRoster(locals.db, new Date(), platform?.env);
			console.log(
				'[training-tools] admin applied a held roster change',
				JSON.stringify({ by: session.user.cid, name: displayName(session.user), ...result })
			);
			toastFromServer(
				cookies,
				'success',
				`Applied: ${result.removed} members removed from the roster.`
			);
		} catch (error) {
			if (error instanceof RosterHoldError) {
				// No count when the hold cleared and a new one opened since the check
				// above: the release didn't apply to it, so the list is out of date.
				const more = error.moreMissing ? `: ${error.moreMissing} more are missing` : '';
				return fail(409, {
					holdError: `The roster changed since you looked${more}. Check the list and apply again.`
				});
			}
			// The sync died before it read the release (VATUSA unreachable, say):
			// a release is good for one run, so do not leave it for a later one.
			await clearRosterRelease(locals.db);
			throw error;
		}
	}
};
