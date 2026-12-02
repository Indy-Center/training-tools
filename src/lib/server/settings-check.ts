import { CRON_INTERVAL_MINUTES } from '$lib/job-health';
import { resolveJiraConfig } from '$lib/server/jira/client';

/** What the app needs set, and what goes without it. */
type Setting = { label: string; set: (env: Partial<Env>) => boolean; missing: string };

const SETTINGS: Setting[] = [
	{
		label: 'Jira credentials',
		set: (env) => resolveJiraConfig(env) !== null,
		missing: 'Requests are saved but cannot be filed on the TRK board, or read back from it.'
	},
	{
		label: 'Jira webhook secret',
		set: (env) => Boolean(env.JIRA_WEBHOOK_SECRET?.trim()),
		missing: `Board changes are only picked up by the ${CRON_INTERVAL_MINUTES}-minute sweep.`
	},
	{
		label: 'VATUSA API key',
		set: (env) => Boolean(env.VATUSA_API_KEY?.trim()),
		missing:
			'Written courses cannot be assigned on VATUSA from the waitlist, and passes are not picked up automatically.'
	},
	{
		label: 'Larry, for Discord notices',
		set: (env) => Boolean(env.LARRY),
		missing: 'Notices to Discord are logged and not sent.'
	}
];

/**
 * Check the settings the app needs are set: whether each is, never its value.
 *
 * Throws one line for each that is not, so the job's error (and the alert
 * carrying it) says which.
 */
export function checkSettings(env: Partial<Env>): { set: number } {
	const unset = SETTINGS.filter((setting) => !setting.set(env));
	if (unset.length > 0) {
		throw new Error(unset.map((s) => `${s.label} is not set: ${s.missing}`).join('\n'));
	}
	return { set: SETTINGS.length };
}
