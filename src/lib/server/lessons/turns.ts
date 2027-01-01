import { CRON_INTERVAL_MINUTES } from '$lib/job-health';

/**
 * A retry queue in the order this run takes it. A job tries only `each` of
 * its queue a run; taken oldest first every time, the same `each` that VATUSA
 * or Jira keeps refusing would be all it ever tried. So each run starts where
 * the last one stopped, and every row gets its turn within
 * `queue.length / each` runs, however many are stuck.
 *
 * The start is worked out from the clock, one step per run of the cron, so
 * nothing is stored. A queue of `each` or fewer is tried whole, in its order.
 */
export function inTurn<T>(queue: readonly T[], now: Date, each: number): T[] {
	if (queue.length <= each) return [...queue];
	const run = Math.floor(now.getTime() / (CRON_INTERVAL_MINUTES * 60_000));
	const start = (run * each) % queue.length;
	return [...queue.slice(start), ...queue.slice(0, start)];
}
