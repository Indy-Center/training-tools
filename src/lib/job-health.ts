/**
 * The cron's interval, client-safe. The rows of `job_health` are written and
 * read by `$lib/server/job-health.ts`.
 */

/** How often the cron fires. Mirrors `triggers.crons` in wrangler.jsonc. */
export const CRON_INTERVAL_MINUTES = 10;
