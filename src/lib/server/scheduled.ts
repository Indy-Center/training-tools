import type { Database } from '$lib/server/db';
import { syncRoster } from '$lib/server/roster';
import { grantArrivalCertifications } from '$lib/server/certifications';
import { collectAtcSessions } from '$lib/server/currency';
import { completePassedVatusaCourses } from '$lib/server/enrollments/waitlist';
import {
	checkTeacherDropdowns,
	identityReads,
	syncTeacherRoster,
	type IdentityReads
} from '$lib/server/teachers';
import {
	announceArrivals,
	announcePairings,
	backfillStatusSince,
	applyPendingCertificationUpdates,
	checkCtrsRecords,
	clearReturnedExaminers,
	fillOwedEditions,
	importBoardIssues,
	processRosterRemovals,
	reconcileEnrollments,
	sendVatusaReminders,
	sweepEnrollmentStatuses
} from '$lib/server/enrollments';
import { deleteClosedDrafts } from '$lib/server/lessons/drafts';
import { runGradesheetFiling } from '$lib/server/lessons/vatusa-filing';
import type { JobRun } from '$lib/server/job-health';
import { checkSettings } from '$lib/server/settings-check';

/**
 * What the 10-minute cron does, in order.
 *
 * Each job is run, logged and recorded by `runScheduledJobs()`, so adding one
 * is adding an entry here — not another copy of the try/catch around it.
 */
export type ScheduledJob = {
	/** Appears in every log line the job produces, and keys its row in `job_health`. */
	name: string;
	/** One line on what it does, for whoever reads the list. */
	description: string;
	/**
	 * Do the work and return what is worth logging, or null to stay quiet —
	 * most runs of most jobs change nothing, and a log line every ten
	 * minutes saying so buries the ones that matter.
	 */
	run: () => Promise<object | null>;
};

/**
 * The jobs, in the order they run.
 *
 * Every job is guarded separately: VATUSA being down must not stop enrollments
 * reaching the staff board, Jira being down must not stop the roster
 * refreshing, and VATSIM being down must not stop either. They share a
 * schedule, not a fate.
 *
 * Order matters in twelve places, each noted below.
 *
 * The jobs that match or write teachers by their initials share one set of
 * reads of identity, `reads`, so each teacher is asked about once in a run. A
 * teacher the run has just added is asked about when a job first needs them.
 * While identity can't be asked, those jobs throw before they write and are
 * retried next run; every other job runs as usual.
 */
export function scheduledJobs(
	db: Database,
	env: Env,
	reads: IdentityReads = identityReads(env)
): ScheduledJob[] {
	return [
		{
			// First, and never a reason for the rest not to run: a missing setting
			// is reported by failing here, while every job after it is still tried.
			name: 'settings',
			description: 'Checks the settings the app needs are set.',
			run: async () => checkSettings(env)
		},
		{
			name: 'roster sync',
			description:
				'Refreshes the mirror of the VATUSA roster, and tells larry who changed rating, joined, returned or left.',
			run: async () => {
				const result = await syncRoster(db, new Date(), env);
				// Counts only. The CID lists the sync also returns are for the
				// certification job; logging them would be 157 lines of noise on a
				// first population. Always logged: it is the heartbeat.
				return {
					fetched: result.fetched,
					added: result.added,
					restored: result.restored,
					removed: result.removed
				};
			}
		},
		{
			// After the roster sync, which it reads: a brand-new arrival is certified
			// in the same run rather than waiting another ten minutes.
			name: 'arrival certifications',
			description: 'Grants new arrivals the certification their rating entitles them to.',
			run: async () => {
				const result = await grantArrivalCertifications(db, env);
				return result.pending > 0 ? result : null;
			}
		},
		{
			// Reads the roster as it finds it; nothing depends on where this runs.
			name: 'atc sessions',
			description:
				"Reads a few controllers' finished VATSIM sessions each run, for the currency report.",
			run: async () => {
				const result = await collectAtcSessions(db);
				// Quiet unless VATSIM pushed back: a few are read every run, all day.
				return result.failed > 0 || result.rateLimited ? result : null;
			}
		},
		{
			// After the roster sync, which it reads: someone given INS or MTR on
			// VATUSA is on the teacher roster in the same run.
			name: 'teacher roster sync',
			description: 'Keeps the teacher roster and qualification rules in step with ZID INS and MTR.',
			run: async () => {
				const result = await syncTeacherRoster(db, env, new Date(), reads);
				const { teachers, ...changes } = result;
				return Object.values(changes).some((count) => count > 0) ? result : null;
			}
		},
		{
			// After the teacher roster sync, so the dropdowns are compared with
			// who is a teacher (and an evaluator) as of this run.
			name: 'jira teacher dropdowns',
			description: "Compares TRK's Teacher and RE Instructor options with the teacher roster.",
			run: async () => {
				const result = await checkTeacherDropdowns(db, env, reads);
				if (!result) return null;
				const drift = [result.teacher, result.reInstructor].some(
					(d) => d.add.length + d.remove.length + d.rename.length > 0
				);
				return drift ? result : null;
			}
		},
		{
			// Before the reconcile. An unfiled row whose issue does exist — a filing
			// whose key write-back failed — is adopted here, rather than filed a
			// second time there.
			name: 'jira board import',
			description: 'Creates requests here for TRK issues filed by hand on the board.',
			run: async () => {
				const result = await importBoardIssues(db, env);
				const changed = result.imported + result.adopted + result.skipped > 0;
				return changed || !result.complete ? result : null;
			}
		},
		{
			name: 'enrollment reconcile',
			description: 'Files requests that have not reached the TRK board yet.',
			run: async () => {
				const result = await reconcileEnrollments(db, env);
				return result.pending > 0 ? result : null;
			}
		},
		{
			// After the reconcile, so an issue filed a moment ago can be read back in
			// the same run. The webhook usually gets there first; this is what makes
			// sure nothing is missed when it does not.
			name: 'enrollment status sweep',
			description: 'Reads status, Teacher and RE Instructor back from TRK.',
			run: async () => {
				const result = await sweepEnrollmentStatuses(db, env);
				// After the sweep's own writes: a card it just moved already has its date.
				const backfill = await backfillStatusSince(db, env);
				const quiet = result.updated === 0 && !result.full && result.complete;
				return quiet && backfill.filled === 0 && backfill.failed === 0
					? null
					: { ...result, backfill };
			}
		},
		{
			// The retry for the reads above (the import, the sweep) and the webhook,
			// each of which keeps an edition itself when the CMS can be read.
			name: 'owed editions',
			description:
				"Keeps the course's current edition for students owed one since the CMS could not be read.",
			run: async () => fillOwedEditions(db, env, new Date())
		},
		{
			// After the sweep, so each card is judged at where it is now, and before
			// the announcements, so a restore is finished before they look: a
			// restored request is not announced as an arrival.
			name: 'roster removals',
			description:
				'Removes requests whose student left the home roster, and restores them if they come back.',
			run: async () => {
				const result = await processRosterRemovals(db, env, new Date(), reads);
				const acted =
					result.due +
					result.finished +
					result.closedOnBoard +
					result.restored +
					result.restoreRefused +
					result.expired +
					result.keptInLineCleared;
				return acted > 0 ? result : null;
			}
		},
		{
			// After the roster removals, so a restore window that has just run out
			// takes its drafts in the same run, and one just opened keeps them.
			name: 'lesson drafts',
			description: 'Deletes the lesson drafts of requests closed for good.',
			run: async () => {
				const deleted = await deleteClosedDrafts(db);
				return deleted > 0 ? { deleted } : null;
			}
		},
		{
			// Waits on no other job. A gradesheet VATUSA keeps refusing, or whose
			// card move Jira refuses, is a count here, never a failed job.
			name: 'gradesheet filing',
			description:
				'Sends the gradesheets not on VATUSA yet, oldest first, ten a run, after looking for each there, alerts the training admins to one unfiled after an hour or too long, and retries the card moves gradesheets owe.',
			run: async () => runGradesheetFiling(db, env, new Date())
		},
		{
			// After the sweep, which is what notices a card that was moved to
			// Certification Update by hand: it is certified in the same run.
			// After the sweep, which is what notices a card the TA has sent back into
			// training: its examiner comes off in the same run.
			name: 'examiner cleanup',
			description: 'Removes the examiner from cards sent back into training after a failed exam.',
			run: async () => {
				const result = await clearReturnedExaminers(db, env);
				return result.pending > 0 ? result : null;
			}
		},
		{
			// After the sweep and the examiner cleanup, so each card is judged where
			// it is now, and before the certification pass, so a card a CTRS pass
			// has just moved to Audit is certified in the same run.
			name: 'ctrs records',
			description:
				'Moves a Rating Exam card on a pass or fail, and an In Training card on a Recommend, filed on VATUSA.',
			run: async () => {
				const result = await checkCtrsRecords(db, env, new Date(), reads);
				const { passed, failed, told, errors } = result.ratingExam;
				const recommended = result.inTraining;
				return passed +
					failed +
					told +
					errors +
					recommended.moved +
					recommended.told +
					recommended.errors >
					0
					? result
					: null;
			}
		},
		{
			name: 'certification updates',
			description: 'Applies the certification a finished course earns, and dates the card.',
			run: async () => {
				const result = await applyPendingCertificationUpdates(db, env);
				return result.pending > 0 ? result : null;
			}
		},
		{
			// After the sweep, so a course someone has just been assigned on the board
			// is checked in the same run.
			name: 'vatusa course completions',
			description: 'Dates the card for anyone who has passed their VATUSA written course.',
			run: async () => {
				const result = await completePassedVatusaCourses(db, env, reads);
				return result.completed > 0 ? result : null;
			}
		},
		{
			// After the completions, so someone who has just passed is not reminded.
			name: 'vatusa course reminders',
			description:
				'Messages students when their VATUSA course is assigned, as its 30 days run down, and when they are up.',
			run: async () => {
				const result = await sendVatusaReminders(db, env);
				return result.sent > 0 ? result : null;
			}
		},
		{
			// After the sweep, which is what says who is with which teacher now.
			// larry gives the student the teacher's room before posting.
			name: 'teacher pairings',
			description:
				"Tells a student and their teacher they have been paired, in the teacher's channel.",
			run: async () => {
				const result = await announcePairings(db, env, new Date(), reads);
				return result.announced > 0 ? result : null;
			}
		},
		{
			// Last, after everything that moves a request on: a card certified a moment
			// ago is announced to the TA in the same run.
			name: 'announcements',
			description:
				'Tells evaluators about exams to claim, and the TA about audits and failed exams.',
			run: async () => {
				const result = await announceArrivals(db, env, reads);
				const { updated, deleted } = result.examPosts;
				return result.announced + updated + deleted > 0 ? result : null;
			}
		}
	];
}

/**
 * Run every job, whatever happens to the ones before it.
 *
 * A failure is logged and the next job runs anyway. Once all have run, the
 * first failure is rethrown so the invocation shows as failed in Workers
 * observability — a silent success would hide it.
 *
 * `record` is told how each job went, which is what the job alerts read back. It is
 * bookkeeping: if it throws, that is logged and nothing else changes — it must
 * never be why a job counts as failed, or why the next one does not run.
 */
export async function runScheduledJobs(
	jobs: readonly ScheduledJob[],
	record: (run: JobRun) => Promise<void> = async () => {}
): Promise<void> {
	let failure: unknown = null;

	for (const job of jobs) {
		let run: JobRun;

		try {
			const summary = await job.run();
			if (summary) console.log(`[training-tools] ${job.name}`, JSON.stringify(summary));
			run = { name: job.name, at: new Date(), ok: true, summary };
		} catch (err) {
			// Surfaced in `wrangler tail`. Every job leaves its state as it was on
			// failure (the roster mirror, the sweep cursor), so the next run retries.
			console.error(`[training-tools] ${job.name} failed`, err);
			failure ??= err;
			run = { name: job.name, at: new Date(), ok: false, error: err };
		}

		await record(run).catch((err) =>
			console.error(`[training-tools] could not record ${job.name}`, err)
		);
	}

	if (failure) throw failure;
}
