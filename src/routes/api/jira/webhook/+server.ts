import { json } from '@sveltejs/kit';
import {
	announceArrivals,
	announcePairings,
	applyIssueMove,
	dateCardMove,
	applyPendingCertificationUpdates,
	clearReturnedExaminers,
	keepOwedEdition,
	processRosterRemovals,
	syncEnrollmentIssue
} from '$lib/server/enrollments';
import { syncMembers } from '$lib/server/discord/larry';
import { readDelivery, verifyJiraSignature } from '$lib/server/jira/webhook';
import { JIRA_WEBHOOK_JOB, recordAndAlert, type JobRun } from '$lib/server/job-health';
import {
	InitialsUnavailable,
	identityReads,
	isInitialsUnavailableError
} from '$lib/server/teachers';
import type { RequestHandler } from './$types';

/**
 * Jira's "issue updated" webhook for project TRK.
 *
 * **Public** — listed in `PUBLIC_PATHS` in `hooks.server.ts`, because Jira has
 * no session. The HMAC signature is this route's authentication instead, and it
 * is checked before anything else.
 *
 * Once verified, the body's issue is applied directly, ordered by its own
 * `updated` time, and anything older than what is already stored is refused.
 * The first version re-read the issue from Jira instead, and lost In Training:
 * staff set Teacher and then click Assign Teacher two seconds later, and the
 * Teacher edit's read-and-write could land after the transition's. Ordering by
 * time makes delivery order irrelevant, so no `X-Atlassian-Webhook-Identifier`
 * dedup is needed either. A body without fields falls back to a Jira read.
 *
 * Status codes are chosen for Jira's retry policy, which retries 408, 409, 425,
 * 429 and 5xx up to five times and nothing else:
 *
 * | Case                                   | Answer | Retried? |
 * | -------------------------------------- | ------ | -------- |
 * | Applied, stale, ignored, or issue gone | 204    | no       |
 * | Bad or missing signature               | 401    | no       |
 * | Not configured here yet                | 503    | yes      |
 * | Fallback Jira read failed              | 502    | yes      |
 *
 * The 10-minute sweep catches anything that runs out of retries.
 *
 * Each verified delivery is also recorded in `job_health`, off the response path.
 * Unverified requests are not: the endpoint is public, and a row anyone can
 * write to says nothing about whether Jira is reaching us.
 * See decisions/0014-enrollment-status-from-jira.md
 */
export const POST: RequestHandler = async ({ request, locals, platform }) => {
	// Widened to the global Env, where app.d.ts declares the secrets: the
	// generated platform type only knows what `wrangler types` saw in .dev.vars.
	const env: Partial<Env> | undefined = platform?.env;
	const secret = env?.JIRA_WEBHOOK_SECRET?.trim();

	if (!secret) {
		console.error('[training-tools] Jira webhook received but JIRA_WEBHOOK_SECRET is not set');
		return json({ error: 'not configured' }, { status: 503 });
	}

	// Raw text, not request.json(): the signature is over the exact bytes.
	const body = await request.text();

	if (!(await verifyJiraSignature(secret, body, request.headers.get('x-hub-signature')))) {
		return json({ error: 'bad signature' }, { status: 401 });
	}

	let payload: unknown;
	try {
		payload = JSON.parse(body);
	} catch {
		return new Response(null, { status: 204 });
	}

	const delivery = readDelivery(payload, env?.JIRA_PROJECT_KEY ?? 'TRK');
	if (!delivery) return new Response(null, { status: 204 });

	const record = (
		result: { ok: true; summary: object } | { ok: false; error: unknown },
		options?: Parameters<typeof recordAndAlert>[3]
	) => {
		const run: JobRun = { name: JIRA_WEBHOOK_JOB, at: new Date(), ...result };
		const write = recordAndAlert(locals.db, env, run, options).catch((err) =>
			console.error('[training-tools] could not record the Jira webhook', err)
		);
		platform?.ctx?.waitUntil(write);
		return write;
	};

	try {
		let outcome: string;

		if (delivery.issue) {
			const applied = await applyIssueMove(
				locals.db,
				delivery.issue,
				delivery.observedAt,
				new Date(),
				identityReads(env)
			);
			outcome = applied.outcome;
			// A card seen to change status gets the dates the move calls for. Off
			// the response path, like everything else that calls Jira.
			platform?.ctx?.waitUntil(dateCardMove(env, delivery.issue, applied.moved));
			// A new teacher or status can change the student's groups: larry is told now.
			if (applied.regrouped) platform?.ctx?.waitUntil(syncMembers(env, [applied.regrouped]));
			// A first assignment on a gradesheets course keeps the course's current
			// edition. Off the response path: it reads the CMS, and the cron fills
			// what this leaves owed.
			if (applied.owesEdition) {
				platform?.ctx?.waitUntil(keepOwedEdition(env, locals.db, applied.owesEdition, new Date()));
			}
		} else {
			const result = await syncEnrollmentIssue(locals.db, env, delivery.key);
			if (!result.ok) {
				console.error('[training-tools] Jira webhook: Jira credentials are not configured');
				return json({ error: 'not configured' }, { status: 503 });
			}
			outcome = result.outcome;
		}

		// One line per delivery: TRK sees a handful of changes a day, and this is
		// what answers "did the webhook see it" from `wrangler tail`.
		console.log(
			'[training-tools] jira webhook',
			JSON.stringify({
				issue: delivery.key,
				status: delivery.issue?.fields?.status?.name ?? null,
				observedAt: delivery.observedAt?.toISOString() ?? null,
				outcome
			})
		);
		// Each delivery is recorded once, so a row never reads "ok" and then
		// "failed" for the same delivery, and the tech team is told when the
		// webhook starts failing, not at every card moved while it does.
		const delivered = { ok: true, summary: { issue: delivery.key, outcome } } as const;
		// A delivery that changed no card runs none of the passes that need every
		// teacher's initials, so it can't say they are readable again: a failure
		// recorded for that stands, and this delivery goes unrecorded, until a
		// card's change reads them.
		if (outcome !== 'updated') record(delivered, { keepsFailure: isInitialsUnavailableError });

		// A card that has just reached Certification Update — by any hand — gets
		// its certification now, and one just sent back into training loses its
		// examiner now, rather than at the next cron run. Off the response path:
		// Jira is waiting on this request, and the cron is the guarantee.
		if (outcome === 'updated') {
			const started = Date.now();
			const followUp = Promise.all([
				applyPendingCertificationUpdates(locals.db, env),
				clearReturnedExaminers(locals.db, env)
			])
				// After both: the roster removals, which judge the card where it now
				// is (a card taken off Removed by hand is a restore); then announce
				// what the card's new place calls for, and a student and teacher
				// who have just been paired. Removals first, as in the cron, so a
				// restore is not announced as an arrival.
				.then(async () => {
					// One set of reads of identity for the three: each matches teachers
					// by their initials, and throws before writing while it can't be asked.
					const reads = identityReads(env);
					const now = new Date();
					const removals = await processRosterRemovals(locals.db, env, now, reads);
					const arrivals = await announceArrivals(locals.db, env, reads);
					const pairings = await announcePairings(locals.db, env, now, reads);
					// What the cron logs for each job, for a delivery: without it a
					// pass that never finished looks the same as one with nothing to do.
					console.log(
						'[training-tools] jira webhook follow-up',
						JSON.stringify({
							issue: delivery.key,
							removals,
							arrivals,
							pairings,
							ms: Date.now() - started
						})
					);
					await record(delivered);
				})
				.catch((err) => {
					console.error('[training-tools] end-of-course pass after webhook failed', err);
					// Identity being unreadable is reported as it is for a cron job; the
					// cron retries what this left undone. Anything else is logged only:
					// the delivery itself was applied.
					return record(err instanceof InitialsUnavailable ? { ok: false, error: err } : delivered);
				});
			platform?.ctx?.waitUntil(followUp);
		}
		return new Response(null, { status: 204 });
	} catch (err) {
		console.error('[training-tools] Jira webhook failed', delivery.key, err);
		record({ ok: false, error: err });
		return json({ error: 'upstream' }, { status: 502 });
	}
};
