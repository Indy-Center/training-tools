import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { jobHealthTable } from '$lib/db/schema/job-health';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { TEACHER_FIELD } from '$lib/server/jira/status';
import { JIRA_WEBHOOK_JOB, recordJobRun } from '$lib/server/job-health';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, fakeIdentity, usersWithInitials, type Reply } from '$lib/testing/identity';
import { POST } from './+server';

/**
 * A delivery from Jira, as far as `job_health` and the tech team's alerts go.
 * In-memory D1; identity faked at `fetch` and larry as a binding; Jira's own
 * API unset, so nothing here calls it. The people are made up.
 */

const SECRET = 'made-up-webhook-secret';
const TEACHER = '2000001';
const STUDENT = '1000001';

let db: Database;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});

	// Migration 0010 seeds the real teacher roster; start from ours instead.
	await db.delete(teachersTable);
	await db.insert(teachersTable).values({ cid: TEACHER, roles: ['MTR'] });
	await db.insert(rosterMembersTable).values(
		[TEACHER, STUDENT].map((cid) => ({
			cid,
			firstName: 'Jo',
			lastName: cid,
			rating: 4,
			ratingShort: 'S3',
			membership: 'home' as const,
			facility: FACILITY_ID,
			discordId: `9${cid}`,
			data: {} as never
		}))
	);
	await db.insert(enrollmentsTable).values({
		id: 'e1',
		cid: STUDENT,
		course: 'S-GC',
		status: 'waitlist',
		submittedName: 'Jo 1000001',
		jiraIssueKey: 'TRK-9001',
		announcedStatus: 'waitlist'
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** The webhook, with what it told the tech team and a way to send it a delivery. */
function webhook(users: Record<string, Reply>) {
	vi.stubGlobal('fetch', fakeIdentity({ users }).fetch);

	const alerts: string[] = [];
	const env = {
		...IDENTITY_ENV,
		JIRA_WEBHOOK_SECRET: SECRET,
		LARRY: {
			enqueue: async (message: { embeds: { title: string }[] }) => {
				alerts.push(message.embeds[0].title);
			},
			enqueueDirect: async () => 'queued',
			send: async () => ({ messageId: 'm1' }),
			syncMembers: async () => [],
			postToGroup: async () => 'posted'
		}
	} as unknown as Env;

	/** The card as Jira delivers it: In Training with `teacher`, changed at `updated`. */
	async function deliver(teacher: string, updated: string) {
		const body = JSON.stringify({
			webhookEvent: 'jira:issue_updated',
			issue: {
				key: 'TRK-9001',
				fields: {
					status: { name: 'In Training' },
					[TEACHER_FIELD]: { value: teacher },
					updated
				}
			}
		});
		const pending: Promise<unknown>[] = [];
		const response = await POST({
			request: new Request('https://training.test/api/jira/webhook', {
				method: 'POST',
				body,
				headers: {
					'x-hub-signature': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`
				}
			}),
			locals: { db },
			platform: { env, ctx: { waitUntil: (work: Promise<unknown>) => pending.push(work) } }
		} as unknown as Parameters<typeof POST>[0]);
		// Everything left for after the response, and whatever that leaves in turn.
		for (let done = 0; done < pending.length; done++) await pending[done];
		return response.status;
	}

	const health = () =>
		db.query.jobHealthTable.findFirst({ where: (row, { eq }) => eq(row.name, JIRA_WEBHOOK_JOB) });

	return {
		alerts: alerts.filter.bind(alerts, (title) => title.startsWith('Background job')),
		deliver,
		health
	};
}

describe('the Jira webhook and identity', () => {
	it('records each delivery once while identity is down, and tells the tech team once', async () => {
		const { alerts, deliver, health } = webhook({ [TEACHER]: 500 });

		// Each pairs the student with a teacher, which is announced by initials.
		expect(await deliver('QX', '2026-11-02T10:00:00.000-0500')).toBe(204);
		expect(await health()).toMatchObject({ lastOk: false, failuresInARow: 1 });
		expect(await deliver('QY', '2026-11-02T10:05:00.000-0500')).toBe(204);

		expect(await health()).toMatchObject({
			lastOk: false,
			failuresInARow: 2,
			lastSuccessAt: null,
			lastError: `Identity could not be asked for the initials of ${TEACHER}`
		});
		expect(alerts()).toEqual([`Background job failing: ${JIRA_WEBHOOK_JOB}`]);
	});

	it('keeps the failure through deliveries that change no card, and recovers once', async () => {
		const users: Record<string, Reply> = { [TEACHER]: 500 };
		const { alerts, deliver, health } = webhook(users);
		const failing = `Background job failing: ${JIRA_WEBHOOK_JOB}`;

		// A card moved, then delivered again with nothing changed; twice over.
		expect(await deliver('QX', '2026-11-02T10:00:00.000-0500')).toBe(204);
		expect(await deliver('QX', '2026-11-02T10:00:05.000-0500')).toBe(204);
		expect(await health()).toMatchObject({ lastOk: false, failuresInARow: 1 });
		expect(await deliver('QY', '2026-11-02T10:05:00.000-0500')).toBe(204);
		expect(await deliver('QY', '2026-11-02T10:05:05.000-0500')).toBe(204);

		expect(await health()).toMatchObject({
			lastOk: false,
			failuresInARow: 2,
			lastSuccessAt: null
		});
		expect(alerts()).toEqual([failing]);

		// Identity answers again: the next card moved is what shows it.
		Object.assign(users, usersWithInitials({ [TEACHER]: 'QX' }));
		expect(await deliver('QX', '2026-11-02T10:10:00.000-0500')).toBe(204);
		expect(await deliver('QX', '2026-11-02T10:10:05.000-0500')).toBe(204);

		expect(await health()).toMatchObject({ lastOk: true, failuresInARow: 0 });
		expect(alerts()).toEqual([failing, `Background job recovered: ${JIRA_WEBHOOK_JOB}`]);
	});

	it('clears a failure that was not about initials on a delivery that changes no card', async () => {
		const { alerts, deliver, health } = webhook(usersWithInitials({ [TEACHER]: 'QX' }));

		expect(await deliver('QX', '2026-11-02T10:00:00.000-0500')).toBe(204);
		await recordJobRun(db, {
			name: JIRA_WEBHOOK_JOB,
			at: new Date('2026-11-02T15:01:00Z'),
			ok: false,
			error: new Error('Jira answered 500')
		});
		expect(await deliver('QX', '2026-11-02T10:02:00.000-0500')).toBe(204);

		expect(await health()).toMatchObject({
			lastOk: true,
			failuresInARow: 0,
			lastError: 'Jira answered 500'
		});
		expect(alerts()).toEqual([`Background job recovered: ${JIRA_WEBHOOK_JOB}`]);
	});

	it('records a delivery as working when identity answers', async () => {
		const { alerts, deliver, health } = webhook(usersWithInitials({ [TEACHER]: 'QX' }));

		expect(await deliver('QX', '2026-11-02T10:00:00.000-0500')).toBe(204);

		expect(await health()).toMatchObject({ lastOk: true, failuresInARow: 0 });
		expect(alerts()).toEqual([]);
		expect((await db.select().from(jobHealthTable)).map((row) => row.name)).toEqual([
			JIRA_WEBHOOK_JOB
		]);
	});
});
