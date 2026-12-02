import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import type { JobRun } from '$lib/server/job-health';
import { testDb } from '$lib/server/test-db';
import { InitialsUnavailable } from '$lib/server/teachers';
import {
	IDENTITY_ENV,
	IDENTITY_URL,
	fakeIdentity,
	usersWithInitials,
	type Reply
} from '$lib/testing/identity';
import { runScheduledJobs, scheduledJobs } from './scheduled';

/**
 * One cron run, as far as teachers' initials go: the jobs that need them share
 * one set of reads of identity, and are the only ones to stop when it can't be
 * asked. Against the in-memory D1, with identity faked at `fetch` and larry
 * faked as a binding; Jira and VATUSA's key are unset, as on a fresh checkout.
 *
 * The roster sync is left out: it reads VATUSA's roster over the network, and
 * has nothing to do with initials.
 */

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

// Made-up people; nothing here is a real controller.
const STAYS = '2000001';
const LEAVES = '2000002';
const JOINS = '2000003';

/** The jobs that match or write teachers by initials, given the work below. */
const NEED_INITIALS = [
	'teacher roster sync',
	'roster removals',
	'teacher pairings',
	'announcements'
];

let db: Database;

const person = (cid: string, roles: string[] = [], extra = {}) => ({
	cid,
	firstName: 'Jo',
	lastName: cid,
	rating: 4,
	ratingShort: 'S3',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { roles: roles.map((role) => ({ facility: FACILITY_ID, role })) } as never,
	...extra
});

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});

	// Migration 0010 seeds the real teacher roster; start from ours instead.
	await db.delete(teachersTable);
	await db.insert(teachersTable).values([
		{ cid: STAYS, roles: ['MTR'] },
		// Holds no role on the roster any more: the teacher sync removes them.
		{ cid: LEAVES, roles: ['MTR'] }
	]);
	await db.insert(rosterMembersTable).values([
		person(STAYS, ['MTR']),
		person(LEAVES),
		// A mentor the teacher sync has not seen yet: it adds them this run.
		person(JOINS, ['MTR']),
		person('1000001'),
		person('1000002'),
		// Off the home roster for two days: their request is due for removal.
		person('1000003', [], { membership: 'visit', leftHomeAt: new Date(NOW - 2 * DAY) })
	]);
	await db.insert(enrollmentsTable).values([
		// Paired with a teacher, and nobody told yet.
		{
			id: 'pairing',
			cid: '1000001',
			course: 'S-GC',
			status: 'in-training',
			submittedName: 'Jo 1000001',
			teacher: 'QX',
			announcedStatus: 'in-training'
		},
		// Arrived at Rating Exam, and not announced yet.
		{
			id: 'exam',
			cid: '1000002',
			course: 'S-GC',
			status: 'rating-exam',
			submittedName: 'Jo 1000002',
			teacher: 'QX'
		},
		{
			id: 'departed',
			cid: '1000003',
			course: 'S-LC',
			status: 'waitlist',
			submittedName: 'Jo 1000003',
			announcedStatus: 'waitlist'
		}
	]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function fakeLarry() {
	const posts: string[] = [];
	const env = {
		...IDENTITY_ENV,
		LARRY: {
			enqueue: async () => {},
			enqueueDirect: async () => 'queued',
			enqueueEdit: async () => {},
			enqueueDelete: async () => {},
			send: async () => ({ messageId: 'm1' }),
			syncMembers: async () => [],
			postToGroup: async (post: { key: string }) => {
				posts.push(post.key);
				return 'posted';
			}
		}
	} as unknown as Env;
	return { env, posts };
}

/** Run every job but the roster sync; how each went, by name. */
async function run(users: Record<string, Reply>) {
	const identity = fakeIdentity({ users });
	vi.stubGlobal('fetch', identity.fetch);
	const { env, posts } = fakeLarry();

	const runs: JobRun[] = [];
	const jobs = scheduledJobs(db, env).filter(
		(job) => job.name !== 'roster sync' && job.name !== 'settings'
	);
	const outcome = await runScheduledJobs(jobs, async (job) => void runs.push(job)).then(
		() => null,
		(err: unknown) => err
	);

	const asked = identity.requests
		.map((request) => request.url)
		.filter((url) => url.startsWith(`${IDENTITY_URL}/api/users/`))
		.map((url) => url.slice(`${IDENTITY_URL}/api/users/`.length));
	return { runs, outcome, asked, posts, jobs: jobs.map((job) => job.name) };
}

describe('a cron run and identity', () => {
	it('stops only the jobs that need initials while identity is down, and writes nothing in them', async () => {
		const { runs, outcome, jobs, posts } = await run({
			[STAYS]: 'down',
			[LEAVES]: 'down',
			[JOINS]: 'down'
		});

		const failed = runs.filter((job) => !job.ok);
		expect(failed.map((job) => job.name)).toEqual(NEED_INITIALS);
		for (const job of failed) {
			expect(job.ok === false && job.error).toBeInstanceOf(InitialsUnavailable);
		}
		// Every other job ran, and the run reports the failure.
		expect(runs.map((job) => job.name)).toEqual(jobs);
		expect(outcome).toBeInstanceOf(InitialsUnavailable);

		// Left as they were, for the next run.
		const teachers = await db.select().from(teachersTable);
		expect(teachers.map((row) => [row.cid, row.removedAt])).toEqual([
			[STAYS, null],
			[LEAVES, null]
		]);
		const requests = await db.select().from(enrollmentsTable);
		expect(requests.find((row) => row.id === 'departed')?.status).toBe('waitlist');
		expect(requests.find((row) => row.id === 'exam')?.announcedStatus).toBeNull();
		expect(requests.find((row) => row.id === 'pairing')?.announcedTeacher).toBeNull();
		expect(posts).toEqual([]);
	});

	it('stops them on a 500 for one teacher, too', async () => {
		const { runs } = await run({ ...usersWithInitials({ [STAYS]: 'QX' }), [LEAVES]: 500 });

		expect(runs.filter((job) => !job.ok).map((job) => job.name)).toEqual(NEED_INITIALS);
	});

	it('asks identity about each teacher once in a run, one added by the run included', async () => {
		// LEAVES has never signed in (a 404): that is an answer, not a failure.
		const { runs, outcome, asked, posts } = await run(
			usersWithInitials({ [STAYS]: 'QX', [JOINS]: 'QZ' })
		);

		expect(outcome).toBeNull();
		expect(runs.filter((job) => !job.ok)).toEqual([]);
		expect([...asked].sort()).toEqual([STAYS, LEAVES, JOINS]);
		// And the jobs did their work with what it answered.
		expect(posts).toEqual([`teacher:${STAYS}`]);
		const requests = await db.select().from(enrollmentsTable);
		expect(requests.find((row) => row.id === 'departed')?.status).toBe('removed');
		expect(requests.find((row) => row.id === 'exam')?.announcedStatus).toBe('rating-exam');
	});
});
