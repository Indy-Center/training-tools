import { describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { recordAndAlert } from '$lib/server/job-health';
import { runScheduledJobs, scheduledJobs } from '$lib/server/scheduled';
import { testDb } from '$lib/server/test-db';
import { JIRA_ENV } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { checkSettings } from './settings-check';

const allSet = (larry = fakeLarry()) =>
	({
		...JIRA_ENV,
		JIRA_WEBHOOK_SECRET: 'made-up-secret',
		VATUSA_API_KEY: 'made-up-key',
		LARRY: larry.binding
	}) as unknown as Env;

describe('checkSettings', () => {
	it('reports four set when all are', () => {
		expect(checkSettings(allSet())).toEqual({ set: 4 });
	});

	it('names an unset one, with what goes without it', () => {
		const env = { ...allSet(), VATUSA_API_KEY: '  ' } as Env;
		expect(() => checkSettings(env)).toThrow(
			'VATUSA API key is not set: Written courses cannot be assigned on VATUSA from the waitlist, and passes are not picked up automatically.'
		);
	});

	it('names each of two unset, one line each', () => {
		const env = { ...allSet(), JIRA_API_TOKEN: undefined, JIRA_WEBHOOK_SECRET: undefined } as Env;
		let message = '';
		try {
			checkSettings(env);
		} catch (err) {
			message = (err as Error).message;
		}
		expect(message.split('\n')).toEqual([
			'Jira credentials is not set: Requests are saved but cannot be filed on the TRK board, or read back from it.',
			'Jira webhook secret is not set: Board changes are only picked up by the 10-minute sweep.'
		]);
	});
});

describe('the settings job', () => {
	it('is first in the list', () => {
		const first = scheduledJobs({} as Database, {} as Env)[0];
		expect(first.name).toBe('settings');
		expect(first.description).toBe('Checks the settings the app needs are set.');
	});

	it('tells the tech team once when a setting goes missing, and once when it is back', async () => {
		const db = testDb();
		const larry = fakeLarry();
		const good = allSet(larry);
		const bad = { ...good, VATUSA_API_KEY: undefined } as Env;
		const settings = (env: Env) => scheduledJobs(db, env).slice(0, 1);
		const run = async (env: Env) => {
			vi.spyOn(console, 'error').mockImplementation(() => {});
			await runScheduledJobs(settings(env), (r) => recordAndAlert(db, env, r)).catch(() => {});
		};

		await run(good);
		expect(larry.channel).toHaveLength(0);

		await run(bad);
		expect(larry.channel).toHaveLength(1);
		expect(larry.channel[0].channel).toBe('tech-team-alerts');
		const [failing] = larry.channel[0].embeds ?? [];
		expect(failing.title).toBe('Background job failing: settings');
		expect(failing.fields).toEqual([
			{
				inline: false,
				name: 'Error',
				value:
					'VATUSA API key is not set: Written courses cannot be assigned on VATUSA from the waitlist, and passes are not picked up automatically.'
			}
		]);

		await run(bad);
		expect(larry.channel).toHaveLength(1);

		await run(good);
		expect(larry.channel).toHaveLength(2);
		const [recovered] = larry.channel[1].embeds ?? [];
		expect(recovered.title).toBe('Background job recovered: settings');
		expect(recovered.description).toBe('Working again after 2 failed runs.');
	});

	it('never stops the jobs after it', async () => {
		const ran: string[] = [];
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const [settings] = scheduledJobs({} as Database, {} as Env);
		await expect(
			runScheduledJobs([
				settings,
				{
					name: 'next',
					description: 'x',
					run: async () => {
						ran.push('next');
						return null;
					}
				}
			])
		).rejects.toThrow('is not set');
		expect(ran).toEqual(['next']);
	});
});
