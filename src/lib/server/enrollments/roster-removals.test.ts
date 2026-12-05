import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { InitialsUnavailable } from '$lib/server/teachers';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable, type InsertRosterMember } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { IDENTITY_ENV, identityBeside, usersWithInitials } from '$lib/testing/identity';
import { getUnfiledEnrollments, getWaitlistPosition, getWaitlistStats, retryFiling } from './index';
import { getStanding } from './own-standing';
import { reconcileEnrollments } from './reconcile';
import { processRosterRemovals } from './roster-removals';

/** The request open to its student, as their own pages decide it. */
const openRequest = async (db: Database, cid: string) => (await getStanding(db, cid)).open;

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-10-22T12:00:00Z');
/** Two days before NOW: a facility day of 2026-10-20, so restore by 2026-11-19. */
const LEFT = new Date('2026-10-20T15:00:00Z');

let db: Database;

/** Identity's answers: the two teachers the notice tests add, with initials no seeded teacher holds. */
const users = usersWithInitials({ '2000001': 'QX', '2000002': 'QZ' });

beforeEach(() => {
	db = testDb();
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	// Until `fakeJira()` puts TRK beside identity.
	vi.stubGlobal(
		'fetch',
		identityBeside(() => new Response(null, { status: 500 }), { users }).fetch
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function addMember(overrides: Partial<InsertRosterMember> & { cid: string }) {
	await db.insert(rosterMembersTable).values({
		firstName: 'Jo',
		lastName: 'Rivera',
		rating: 3,
		ratingShort: 'S2',
		membership: 'home',
		facility: 'ZID',
		data: {} as VatusaRosterMember,
		...overrides
	});
}

async function addRequest(overrides: Partial<InsertEnrollment> & { id: string; cid: string }) {
	await db.insert(enrollmentsTable).values({
		course: 'S-LC',
		status: 'waitlist',
		submittedName: 'Jo Rivera',
		notificationPreference: 'discord',
		createdAt: new Date('2026-09-01T00:00:00Z'),
		...overrides
	});
}

const row = async (id: string) =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, id) }))!;

type Card = { status: string; updated: string };

/**
 * TRK, as far as a removal touches it. `refuse` leaves no transition to Removed;
 * `refuseReason` answers 400 to a Removal Reason write.
 */
function fakeJira(cards: Record<string, Card>, { refuse = false, refuseReason = false } = {}) {
	const calls: { method: string; path: string; body: any }[] = [];

	vi.stubGlobal(
		'fetch',
		identityBeside(
			async (input, request) => {
				const init = request as { method: string; body?: string };
				const path = new URL(String(input)).pathname.replace('/rest/api/3', '');
				const body = init.body ? JSON.parse(init.body) : undefined;
				calls.push({ method: init.method, path, body });

				const [, key, rest = ''] = path.match(/^\/issue\/([^/]+)(\/.*)?$/) ?? [];
				const card = cards[decodeURIComponent(key ?? '')];
				if (!card) return new Response('not found', { status: 404 });

				if (rest === '/comment') return Response.json({}, { status: 201 });
				if (rest === '/transitions' && init.method === 'GET') {
					return Response.json({
						transitions: refuse
							? []
							: [{ id: '91', name: 'Remove', to: { id: '6', name: 'Removed' } }]
					});
				}
				if (rest === '/transitions') {
					card.status = 'Removed';
					card.updated = new Date(new Date(card.updated).getTime() + 60_000).toISOString();
					return new Response(null, { status: 204 });
				}
				if (init.method === 'PUT' && refuseReason && 'customfield_10323' in body.fields) {
					return Response.json(
						{ errors: { customfield_10323: 'Option not valid' } },
						{ status: 400 }
					);
				}
				if (init.method === 'PUT') return new Response(null, { status: 204 });
				return Response.json({
					key,
					fields: { status: { name: card.status }, updated: card.updated }
				});
			},
			{ users }
		).fetch
	);

	const comments = () =>
		calls
			.filter((call) => call.path.endsWith('/comment'))
			.map((call) => ({
				issue: call.path.split('/')[2],
				text: call.body.body.content.map((p: any) => p.content[0].text).join('\n')
			}));
	const moves = () =>
		calls.filter((call) => call.path.endsWith('/transitions') && call.method === 'POST');

	return { calls, comments, moves };
}

/**
 * Larry, collecting what would have been sent. CIDs in `noAccount` have no
 * Discord account, and a message to one in `refuse` throws.
 */
function fakeLarry({
	noAccount = [],
	refuse = []
}: { noAccount?: string[]; refuse?: string[] } = {}) {
	const channel: {
		title: string;
		description: string;
		fields: { name: string; value: string }[];
	}[] = [];
	const direct: { cid: string; title: string; description: string }[] = [];
	const env = {
		JIRA_BASE_URL: 'https://jira.test',
		JIRA_PROJECT_KEY: 'TRK',
		JIRA_USER_EMAIL: 'bot@example.com',
		JIRA_API_TOKEN: 'token',
		...IDENTITY_ENV,
		LARRY: {
			enqueue: async (message: any) => {
				channel.push(message.embeds[0]);
			},
			enqueueDirect: async (message: any) => {
				if (refuse.includes(message.cid)) throw new Error('identity is down');
				if (noAccount.includes(message.cid)) return 'no-account';
				direct.push({ cid: message.cid, ...message.embeds[0] });
				return 'queued';
			}
		}
	} as unknown as Partial<Env>;
	return { env, channel, direct };
}

const updatedAt = '2026-10-01T10:00:00.000Z';

describe('processRosterRemovals: removal', () => {
	it('comments on a filed request, moves it to Removed, reads it back and stamps the row', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		const jira = fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });
		const { env } = fakeLarry();

		const result = await processRosterRemovals(db, env, NOW);

		expect(jira.comments()).toEqual([
			{
				issue: 'TRK-1',
				text: 'Left the ZID home roster on 2026-10-20. Removed automatically; restored to Waitlist if back on the home roster by 2026-11-19.'
			}
		]);
		expect(jira.moves()).toHaveLength(1);
		expect(result).toMatchObject({ due: 1, removed: 1, refused: 0 });

		const removed = await row('a');
		expect(removed.status).toBe('removed');
		expect(removed.rosterRemovedAt).toEqual(NOW);
		expect(removed.rosterRemovedFrom).toBe('waitlist');
		expect(removed.leftHomeAt).toEqual(LEFT);
		expect(removed.restoreBy).toEqual(new Date(LEFT.getTime() + 30 * DAY));
		expect(removed.restoreClosedAt).toBeNull();
	});

	it('sets Removal Reason to Roster removal before the move', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		const jira = fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });

		await processRosterRemovals(db, fakeLarry().env, NOW);

		const writes = jira.calls.filter((call) => call.method !== 'GET');
		const reason = writes.findIndex(
			(call) => call.method === 'PUT' && 'customfield_10323' in call.body.fields
		);
		const move = writes.findIndex((call) => call.path.endsWith('/transitions'));
		expect(writes[reason]?.body.fields).toEqual({ customfield_10323: { id: '10180' } });
		expect(reason).toBeLessThan(move);
	});

	// The removal matters more than its reason.
	it('still moves the card when Jira refuses the Removal Reason write', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		const jira = fakeJira(
			{ 'TRK-1': { status: 'Waitlist', updated: updatedAt } },
			{ refuseReason: true }
		);

		const result = await processRosterRemovals(db, fakeLarry().env, NOW);

		expect(jira.moves()).toHaveLength(1);
		expect(jira.comments()).toHaveLength(1);
		expect(result).toMatchObject({ due: 1, removed: 1, refused: 0 });
		expect((await row('a')).status).toBe('removed');
	});

	it('names the stage the request left in the comment', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, membership: 'visit' });
		await addRequest({ id: 'a', cid: '1000001', status: 'rating-exam', jiraIssueKey: 'TRK-1' });
		const jira = fakeJira({ 'TRK-1': { status: 'Rating Exam', updated: updatedAt } });

		await processRosterRemovals(db, fakeLarry().env, NOW);

		expect(jira.comments()[0].text).toContain('restored to Rating Exam if back');
		expect((await row('a')).rosterRemovedFrom).toBe('rating-exam');
	});

	it('leaves the row as it was when Jira refuses the move, for the next pass', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } }, { refuse: true });
		const { env, channel, direct } = fakeLarry();

		const result = await processRosterRemovals(db, env, NOW);

		expect(result).toMatchObject({ due: 1, removed: 0, refused: 1 });
		const untouched = await row('a');
		expect(untouched.status).toBe('waitlist');
		expect(untouched.rosterRemovedAt).toBeNull();
		expect(untouched.restoreBy).toBeNull();
		expect(channel).toEqual([]);
		expect(direct).toEqual([]);
	});

	it('stamps an unfiled request and marks it removed here, and the reconcile then leaves it', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001' });
		const jira = fakeJira({});
		const { env } = fakeLarry();

		await processRosterRemovals(db, env, NOW);

		const removed = await row('a');
		expect(removed.status).toBe('removed');
		expect(removed.rosterRemovedAt).toEqual(NOW);
		expect(removed.rosterRemovedFrom).toBe('waitlist');
		expect(removed.restoreBy).toEqual(new Date(LEFT.getTime() + 30 * DAY));

		expect(await reconcileEnrollments(db, env)).toEqual({ pending: 0, filed: 0, failed: 0 });
		expect(jira.calls).toEqual([]);
	});

	it('waits out the 24 hours', async () => {
		await addMember({ cid: '1000001', leftHomeAt: new Date(NOW.getTime() - 23 * 60 * 60 * 1000) });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		const jira = fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });

		const result = await processRosterRemovals(db, fakeLarry().env, NOW);

		expect(result).toMatchObject({ due: 0, removed: 0 });
		expect(jira.calls).toEqual([]);
		expect((await row('a')).status).toBe('waitlist');
	});

	it('leaves a request kept in line', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', keptInLineAt: LEFT, keptInLineBy: '1000099' });

		await processRosterRemovals(db, fakeLarry().env, NOW);

		expect((await row('a')).status).toBe('waitlist');
	});

	it('removes a request once, however many passes run', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		const jira = fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });
		const { env } = fakeLarry();

		await processRosterRemovals(db, env, NOW);
		await processRosterRemovals(db, env, new Date(NOW.getTime() + 10 * 60_000));

		expect(jira.comments()).toHaveLength(1);
	});
});

describe('while the window is open', () => {
	it('a request in its window is open to its student, and not one whose window closed', async () => {
		await addRequest({
			id: 'a',
			cid: '1000001',
			status: 'removed',
			rosterRemovedAt: LEFT,
			rosterRemovedFrom: 'waitlist',
			leftHomeAt: LEFT,
			restoreBy: new Date(LEFT.getTime() + 30 * DAY)
		});
		expect((await openRequest(db, '1000001'))?.id).toBe('a');

		await db
			.update(enrollmentsTable)
			.set({ restoreClosedAt: NOW, restoreClosedReason: 'expired' })
			.where(eq(enrollmentsTable.id, 'a'));
		expect(await openRequest(db, '1000001')).toBeNull();
	});

	it('a staff removal is still closed', async () => {
		await addRequest({ id: 'a', cid: '1000001', status: 'removed' });
		expect(await openRequest(db, '1000001')).toBeNull();
	});

	it('leaves the removed request out of the waitlist counts, so the people behind move up', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addMember({ cid: '1000002' });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		await addRequest({ id: 'b', cid: '1000002', createdAt: new Date('2026-09-05T00:00:00Z') });
		fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });

		const behind = await row('b');
		expect(await getWaitlistPosition(db, behind)).toEqual({ ahead: 1, waiting: 2 });

		await processRosterRemovals(db, fakeLarry().env, NOW);

		expect(await getWaitlistPosition(db, behind)).toEqual({ ahead: 0, waiting: 1 });
		const course = (await getWaitlistStats(db)).find((c) => c.code === 'S-LC');
		expect(course?.waiting).toBe(1);
	});
});

describe('processRosterRemovals: notices', () => {
	beforeEach(async () => {
		await db.insert(teachersTable).values([
			// Their initials are identity's: see `users`.
			{ cid: '2000001', roles: ['MTR'] },
			{ cid: '2000002', roles: ['INS'] }
		]);
		await addMember({ cid: '2000001', firstName: 'Sam', lastName: 'Wells' });
		await addMember({ cid: '2000002', firstName: 'Hal', lastName: 'Ito' });
	});

	it('a Waitlist request: the training admins and the student', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });
		const { env, channel, direct } = fakeLarry();

		await processRosterRemovals(db, env, NOW);

		expect(channel.map((m) => m.title)).toEqual(['Left the home roster: Jo Rivera']);
		expect(channel[0].fields.find((f) => f.name === 'Not told')).toBeUndefined();
		expect(direct.map((m) => [m.cid, m.title])).toEqual([
			['1000001', 'Your training request is paused']
		]);
		expect(direct[0].description).toContain('by November 19, 2026');
	});

	it('an In Training request: the teacher as well', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', status: 'in-training', teacher: 'QX' });
		const { env, channel, direct } = fakeLarry();

		await processRosterRemovals(db, env, NOW);

		expect(channel).toHaveLength(1);
		expect(direct.map((m) => [m.cid, m.title])).toEqual([
			['1000001', 'Your training request is paused'],
			['2000001', 'Jo Rivera has left the home roster']
		]);
	});

	it('a claimed Rating Exam: the examiner, not the teacher', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({
			id: 'a',
			cid: '1000001',
			status: 'rating-exam',
			teacher: 'QX',
			reInstructor: 'QZ'
		});
		const { env, direct } = fakeLarry();

		await processRosterRemovals(db, env, NOW);

		expect(direct.map((m) => [m.cid, m.title])).toEqual([
			['1000001', 'Your training request is paused'],
			['2000002', "Jo Rivera's rating exam is paused"]
		]);
	});

	const notTold = (channel: { fields: { name: string; value: string }[] }[]) =>
		channel.map((m) => m.fields.find((f) => f.name === 'Not told')?.value);

	it('tells the admins who has no Discord account, and who chose email', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addMember({ cid: '1000003', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', status: 'in-training', teacher: 'QX' });
		await addRequest({ id: 'b', cid: '1000003', notificationPreference: 'email' });
		const { env, channel, direct } = fakeLarry({ noAccount: ['1000001', '2000001'] });

		await processRosterRemovals(db, env, NOW);

		expect(direct).toEqual([]);
		expect(notTold(channel)).toEqual([
			'the student (no Discord account linked), teacher QX (no Discord account linked)',
			'the student (chose email)'
		]);
	});

	it('tells the admins which initials are nobody on the teacher roster', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addMember({ cid: '1000003', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', status: 'in-training', teacher: 'VATUSA' });
		await addRequest({ id: 'b', cid: '1000003', status: 'rating-exam', reInstructor: 'QQ' });
		const { env, channel, direct } = fakeLarry();

		await processRosterRemovals(db, env, NOW);

		expect(direct.map((m) => m.cid)).toEqual(['1000001', '1000003']);
		expect(notTold(channel)).toEqual([
			'teacher VATUSA (not on the teacher roster)',
			'examiner QQ (not on the teacher roster)'
		]);
	});

	it('tells the admins whose message was refused', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', status: 'in-training', teacher: 'QX' });
		const { env, channel, direct } = fakeLarry({ refuse: ['1000001', '2000001'] });

		await processRosterRemovals(db, env, NOW);

		expect(direct).toEqual([]);
		expect(notTold(channel)).toEqual([
			'the student (message refused), teacher QX (message refused)'
		]);
	});

	describe('a pair two teachers share', () => {
		beforeEach(async () => {
			await db.insert(teachersTable).values({
				cid: '2000003',
				roles: ['MTR'],
				joinedAt: new Date('2026-01-01T00:00:00Z')
			});
			await db
				.update(teachersTable)
				.set({ joinedAt: new Date('2026-05-01T00:00:00Z') })
				.where(eq(teachersTable.cid, '2000001'));
			await addMember({ cid: '2000003', firstName: 'Ana', lastName: 'Lind' });
			await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
			vi.stubGlobal(
				'fetch',
				identityBeside(() => new Response(null, { status: 500 }), {
					users: usersWithInitials({ '2000001': 'QX', '2000002': 'QZ', '2000003': 'QX' })
				}).fetch
			);
		});

		it('only the older is messaged as the teacher', async () => {
			await addRequest({ id: 'a', cid: '1000001', status: 'in-training', teacher: 'QX' });
			const { env, channel, direct } = fakeLarry();

			await processRosterRemovals(db, env, NOW);

			expect(direct.map((m) => m.cid)).toEqual(['1000001', '2000003']);
			expect(notTold(channel)).toEqual([undefined]);
		});

		it('the holder of the CID the request holds is messaged, not the older', async () => {
			await addRequest({
				id: 'a',
				cid: '1000001',
				status: 'rating-exam',
				teacher: 'QX',
				teacherCid: '2000001',
				reInstructor: 'QX',
				reInstructorCid: '2000001'
			});
			const { env, direct } = fakeLarry();

			await processRosterRemovals(db, env, NOW);

			expect(direct.map((m) => m.cid)).toEqual(['1000001', '2000001']);
		});

		it('only the older is messaged as the examiner', async () => {
			await addRequest({ id: 'a', cid: '1000001', status: 'rating-exam', reInstructor: 'QX' });
			const { env, direct } = fakeLarry();

			await processRosterRemovals(db, env, NOW);

			expect(direct.map((m) => m.cid)).toEqual(['1000001', '2000003']);
		});

		// Not passed to the newer holder, who never had the card.
		it('nobody is messaged as the teacher when the older has no account', async () => {
			await addRequest({ id: 'a', cid: '1000001', status: 'in-training', teacher: 'QX' });
			const { env, channel, direct } = fakeLarry({ noAccount: ['2000003'] });

			await processRosterRemovals(db, env, NOW);

			expect(direct.map((m) => m.cid)).toEqual(['1000001']);
			expect(notTold(channel)).toEqual(['teacher QX (no Discord account linked)']);
		});
	});

	it('messages nobody, and removes nothing, while a teacher could not be looked up', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', status: 'in-training', teacher: 'QX' });
		vi.stubGlobal(
			'fetch',
			identityBeside(() => new Response(null, { status: 500 }), {
				// Not the teacher on the card: any failure leaves who a card names unknown.
				users: { ...users, '2000002': 500 }
			}).fetch
		);
		const { env, channel, direct } = fakeLarry();

		await expect(processRosterRemovals(db, env, NOW)).rejects.toBeInstanceOf(InitialsUnavailable);

		expect(direct).toEqual([]);
		expect(channel).toEqual([]);
		expect((await row('a')).status).toBe('in-training');
	});
});

describe('processRosterRemovals: a departure already past its 30 days', () => {
	const LONG_AGO = new Date(NOW.getTime() - 40 * DAY);

	it('removes and closes requests whose student left more than 30 days ago, with one summary and no DMs', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LONG_AGO, removedAt: LONG_AGO });
		await addMember({ cid: '1000002', leftHomeAt: LONG_AGO, membership: 'visit' });
		await addMember({ cid: '1000003', leftHomeAt: LEFT, removedAt: LEFT });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		await addRequest({ id: 'b', cid: '1000002', status: 'in-training', teacher: 'QX' });
		await addRequest({ id: 'c', cid: '1000003' });
		const jira = fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });
		const { env, channel, direct } = fakeLarry();

		const result = await processRosterRemovals(db, env, NOW);

		expect(result).toMatchObject({ removed: 3, closed: 2 });
		expect(jira.comments()).toHaveLength(1);

		for (const id of ['a', 'b']) {
			const closed = await row(id);
			expect(closed.status).toBe('removed');
			expect(closed.restoreClosedAt).toEqual(NOW);
			expect(closed.restoreClosedReason).toBe('expired');
		}
		expect(await openRequest(db, '1000001')).toBeNull();
		expect((await row('c')).restoreClosedAt).toBeNull();

		// The recent one is told as usual; the old ones only in the summary.
		expect(direct.map((m) => m.cid)).toEqual(['1000003']);
		expect(channel.map((m) => m.title)).toEqual([
			'Left the home roster: Jo Rivera',
			'Closed 2 requests from students who left the home roster'
		]);
	});

	it('closes one at once on a later pass too, rather than asking the student back by a date gone by', async () => {
		const { env, channel, direct } = fakeLarry();
		await processRosterRemovals(db, env, NOW);

		// Kept in line until now, say, or a removal Jira refused for a month.
		await addMember({ cid: '1000001', leftHomeAt: LONG_AGO, removedAt: LONG_AGO });
		await addRequest({ id: 'a', cid: '1000001' });
		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({ removed: 1, closed: 1 });

		expect((await row('a')).restoreClosedReason).toBe('expired');
		expect(channel.map((m) => m.title)).toEqual([
			'Closed 1 request from students who left the home roster'
		]);
		expect(direct).toEqual([]);
	});

	it('closes one Jira refused to remove once it goes through', async () => {
		await addMember({ cid: '1000001', leftHomeAt: LONG_AGO, removedAt: LONG_AGO });
		await addRequest({ id: 'a', cid: '1000001', jiraIssueKey: 'TRK-1' });
		fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } }, { refuse: true });
		const { env } = fakeLarry();

		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({ refused: 1, closed: 0 });

		fakeJira({ 'TRK-1': { status: 'Waitlist', updated: updatedAt } });
		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({ closed: 1 });
		expect((await row('a')).restoreClosedReason).toBe('expired');
	});

	// A pass takes 25; the rest wait for the next.
	it('closes old departures beyond one pass on the next', async () => {
		for (let i = 1; i <= 26; i += 1) {
			const cid = String(1000000 + i);
			await addMember({ cid, leftHomeAt: LONG_AGO, removedAt: LONG_AGO });
			await addRequest({ id: `r${i}`, cid, createdAt: new Date(Date.UTC(2026, 8, 1, 0, i)) });
		}
		const { env, channel, direct } = fakeLarry();

		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({
			due: 26,
			closed: 25,
			deferred: 1
		});
		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({
			closed: 1,
			deferred: 0
		});

		const last = await row('r26');
		expect(last.restoreClosedReason).toBe('expired');
		expect(direct).toEqual([]);
		expect(channel.map((m) => m.title)).toEqual([
			'Closed 25 requests from students who left the home roster',
			'Closed 1 request from students who left the home roster'
		]);
	});
});

describe('unfiled requests removed here', () => {
	beforeEach(async () => {
		await addRequest({
			id: 'a',
			cid: '1000001',
			status: 'removed',
			rosterRemovedAt: LEFT,
			rosterRemovedFrom: 'waitlist',
			leftHomeAt: LEFT,
			restoreBy: new Date(LEFT.getTime() + 30 * DAY)
		});
	});

	it('are not listed as unfiled on /admin', async () => {
		expect(await getUnfiledEnrollments(db)).toEqual([]);
	});

	it('cannot be filed by Retry, in the window or after it closed', async () => {
		const jira = fakeJira({});
		const { env } = fakeLarry();

		expect(await retryFiling(db, env, 'a')).toBe('not-unfiled');

		await db
			.update(enrollmentsTable)
			.set({ restoreClosedAt: NOW, restoreClosedReason: 'expired' })
			.where(eq(enrollmentsTable.id, 'a'));
		expect(await retryFiling(db, env, 'a')).toBe('not-unfiled');
		expect(jira.calls).toEqual([]);
	});
});
