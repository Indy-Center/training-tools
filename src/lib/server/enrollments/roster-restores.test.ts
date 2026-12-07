import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { InitialsUnavailable } from '$lib/server/teachers';
import { testDb } from '$lib/server/test-db';
import {
	enrollmentsTable,
	type InsertEnrollment,
	type RosterRemovableStatus
} from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { RE_INSTRUCTOR_FIELD, TEACHER_FIELD } from '$lib/server/jira/status';
import { IDENTITY_ENV, usersWithInitials, type Reply } from '$lib/testing/identity';
import type { Transition } from '$lib/testing/jira';
import { requestOnFile } from '$lib/testing/seed';
import { addMember, identityAlone, notTold, rosterBoard, rosterLarry, users } from './roster-kit';
import { announceArrivals } from './announce';
import { getWaitlistPosition } from './index';
import { getStanding } from './own-standing';
import { processRosterRemovals } from './roster-removals';

/** The request open to its student, as their own pages decide it. */
const openRequest = async (db: Database, cid: string) => (await getStanding(db, cid)).open;

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-10-25T12:00:00Z');
const LEFT = new Date('2026-10-20T15:00:00Z');
const REMOVED_AT = new Date('2026-10-21T16:00:00Z');
const RESTORE_BY = new Date(LEFT.getTime() + 30 * DAY);
const CREATED = new Date('2026-09-01T00:00:00Z');

let db: Database;

beforeEach(async () => {
	db = testDb();
	// Initials no seeded teacher holds.
	await db.insert(teachersTable).values([
		{ cid: '2000001', roles: ['MTR'] },
		{ cid: '2000002', roles: ['INS'] }
	]);
	// Until `fakeJira()` puts TRK beside identity.
	identityAlone();
	await addMember(db, { cid: '2000001', firstName: 'Sam', lastName: 'Wells' });
	await addMember(db, { cid: '2000002', firstName: 'Hal', lastName: 'Ito' });
});

/** A request the roster removals job took off, still in its window. */
async function addRemoved(
	overrides: Partial<InsertEnrollment> & { id: string; cid: string; from: RosterRemovableStatus }
) {
	const { from, ...rest } = overrides;
	await db.insert(enrollmentsTable).values({
		course: 'S-LC',
		status: 'removed',
		submittedName: 'Jo Rivera',
		notificationPreference: 'discord',
		createdAt: CREATED,
		jiraIssueKey: `TRK-${overrides.id}`,
		rosterRemovedAt: REMOVED_AT,
		rosterRemovedFrom: from,
		leftHomeAt: LEFT,
		restoreBy: RESTORE_BY,
		announcedStatus: 'removed',
		...rest
	});
}

const row = (id: string) => requestOnFile(db, id);

type Card = { status: string; teacher?: string | null; reInstructor?: string | null };

const TARGETS = ['Waitlist', 'In Training', 'Rating Exam', 'Needs CATP', 'Withdrawn', 'Removed'];

/**
 * TRK, as far as a restore touches it. A card at Removed offers the three
 * `Restore to …` transitions plus Needs CATP and Withdrawn, unless `refuse`, or
 * `offered` names what it offers instead. `users` replaces identity's answers.
 */
function fakeJira(
	cards: Record<string, Card>,
	options: {
		refuse?: boolean;
		offered?: { name: string; to: string }[];
		users?: Record<string, Reply>;
	} = {}
) {
	const offer = (name: string, to: string): Transition => ({
		id: String(100 + TARGETS.indexOf(to)),
		name,
		to: { id: String(TARGETS.indexOf(to)), name: to }
	});
	const named = (to: string) =>
		offer(['Waitlist', 'In Training', 'Rating Exam'].includes(to) ? `Restore to ${to}` : to, to);
	const initials = (value?: string | null) => (value ? { value } : null);

	const jira = rosterBoard(
		Object.fromEntries(
			Object.entries(cards).map(([key, card]) => [
				key,
				{
					status: card.status,
					fields: {
						[TEACHER_FIELD]: initials(card.teacher),
						[RE_INSTRUCTOR_FIELD]: initials(card.reInstructor)
					}
				}
			])
		),
		{
			now: new Date('2026-10-22T00:00:00Z'),
			users: options.users,
			transitions: (card) => {
				if (options.offered) return options.offered.map(({ name, to }) => offer(name, to));
				// From Removed, the way back (ticket 02); from anywhere else, Removed.
				if (card.status !== 'Removed') return [named('Removed')];
				return options.refuse ? [] : TARGETS.filter((name) => name !== 'Removed').map(named);
			}
		}
	);
	/** The initials the card's Teacher field holds now. */
	const teacher = (key: string) =>
		(jira.trk.card(key)?.fields[TEACHER_FIELD] as { value: string } | null)?.value ?? null;

	return { ...jira, teacher };
}

const STAGES = [
	['waitlist', 'Waitlist'],
	['in-training', 'In Training'],
	['rating-exam', 'Rating Exam'],
	['needs-catp', 'Needs CATP']
] as const;

describe('processRosterRemovals: restore a student back on the home roster', () => {
	for (const [stage, trk] of STAGES) {
		it(`restores a request removed from ${trk} to ${trk}, at its old place`, async () => {
			await addMember(db, { cid: '1000001' });
			await addRemoved({
				id: 'a',
				cid: '1000001',
				from: stage,
				teacher: stage === 'waitlist' ? null : 'QX',
				reInstructor: stage === 'rating-exam' ? 'QZ' : null
			});
			const jira = fakeJira({
				'TRK-a': {
					status: 'Removed',
					teacher: stage === 'waitlist' ? null : 'QX',
					reInstructor: stage === 'rating-exam' ? 'QZ' : null
				}
			});

			const result = await processRosterRemovals(db, rosterLarry().env, NOW);

			expect(result).toMatchObject({ restored: 1, restoreRefused: 0 });
			expect(jira.moves().map((m) => m.body.transition.id)).toHaveLength(1);
			// The Removed date cleared, and the Teacher left as it was. (The read-back
			// dates a move into In Training if the card has no Teacher Assigned.)
			const edits = jira.edits();
			expect(edits[0]).toEqual({ issue: 'TRK-a', fields: { [JIRA_FIELDS.removed]: null } });
			expect(edits.some((edit) => TEACHER_FIELD in edit.fields)).toBe(false);
			expect(jira.comments()).toEqual([
				{ issue: 'TRK-a', text: `Back on the ZID home roster. Restored to ${trk}.` }
			]);

			const restored = await row('a');
			expect(restored.status).toBe(stage);
			expect(restored.createdAt).toEqual(CREATED);
			expect(restored.rosterRemovedAt).toBeNull();
			expect(restored.rosterRemovedFrom).toBeNull();
			expect(restored.leftHomeAt).toBeNull();
			expect(restored.restoreBy).toBeNull();
			expect(restored.restoreClosedAt).toBeNull();
			expect(restored.keptInLineAt).toBeNull();
			expect(restored.announcedStatus).toBe(stage);
		});
	}

	it('puts the student back at their old place in "N ahead of you"', async () => {
		await addMember(db, { cid: '1000001' });
		await addMember(db, { cid: '1000002' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		await db.insert(enrollmentsTable).values({
			id: 'b',
			cid: '1000002',
			course: 'S-LC',
			submittedName: 'Sam Lee',
			createdAt: new Date('2026-09-05T00:00:00Z')
		});
		fakeJira({ 'TRK-a': { status: 'Removed' } });

		const behind = await row('b');
		expect(await getWaitlistPosition(db, behind)).toEqual({ ahead: 0, waiting: 1 });

		await processRosterRemovals(db, rosterLarry().env, NOW);

		expect(await getWaitlistPosition(db, behind)).toEqual({ ahead: 1, waiting: 2 });
		expect(await getWaitlistPosition(db, await row('a'))).toEqual({ ahead: 0, waiting: 2 });
	});

	for (const [why, change] of [
		['removed from the teacher roster', { removedAt: LEFT }],
		['on LOA', { status: 'loa' as const }]
	] as const) {
		it(`restores In Training to Waitlist, Teacher cleared after the move, when the teacher is ${why}`, async () => {
			await db.update(teachersTable).set(change).where(eq(teachersTable.cid, '2000001'));
			await addMember(db, { cid: '1000001' });
			await addRemoved({ id: 'a', cid: '1000001', from: 'in-training', teacher: 'QX' });
			const jira = fakeJira({ 'TRK-a': { status: 'Removed', teacher: 'QX' } });
			const { env, channel, direct } = rosterLarry();

			await processRosterRemovals(db, env, NOW);

			// The move first, then one edit clearing the Removed date and the Teacher,
			// then the read-back's own write for the move, clearing Removal Reason.
			const order = jira.calls
				.filter(
					(c) => c.method === 'PUT' || (c.method === 'POST' && c.path.endsWith('/transitions'))
				)
				.map((c) => (c.method === 'PUT' ? Object.keys(c.body.fields).sort() : 'move'));
			expect(order).toEqual([
				'move',
				[JIRA_FIELDS.removed, TEACHER_FIELD].sort(),
				[JIRA_FIELDS.removalReason]
			]);
			expect(jira.comments()[0].text).toBe('Back on the ZID home roster. Restored to Waitlist.');

			const restored = await row('a');
			expect(restored.status).toBe('waitlist');
			expect(restored.teacher).toBeNull();
			expect(restored.announcedStatus).toBe('waitlist');

			// The old teacher is not told; the admins hear the teacher was cleared.
			expect(direct().map((m) => m.title)).toEqual(['Your training request is back']);
			expect(channel()[0].fields.find((f) => f.name === 'Teacher')?.value).toBe(
				'QX cleared: no longer an active teacher'
			);
		});
	}

	it('clears the CID held behind a Teacher the restore takes off the card', async () => {
		await db.update(teachersTable).set({ status: 'loa' }).where(eq(teachersTable.cid, '2000001'));
		await addMember(db, { cid: '1000001' });
		await addRemoved({
			id: 'a',
			cid: '1000001',
			from: 'in-training',
			teacher: 'QX',
			teacherCid: '2000001'
		});
		fakeJira({ 'TRK-a': { status: 'Removed', teacher: 'QX' } });

		await processRosterRemovals(db, rosterLarry().env, NOW);

		expect(await row('a')).toMatchObject({ status: 'waitlist', teacher: null, teacherCid: null });
	});

	it('keeps the CID held behind a Teacher the restore leaves on the card', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({
			id: 'a',
			cid: '1000001',
			from: 'in-training',
			teacher: 'QX',
			teacherCid: '2000001'
		});
		fakeJira({ 'TRK-a': { status: 'Removed', teacher: 'QX' } });

		await processRosterRemovals(db, rosterLarry().env, NOW);

		expect(await row('a')).toMatchObject({
			status: 'in-training',
			teacher: 'QX',
			teacherCid: '2000001'
		});
	});

	it('leaves a student still away, and a closed window, alone', async () => {
		await addMember(db, { cid: '1000001', leftHomeAt: LEFT, membership: 'visit' });
		await addMember(db, { cid: '1000002' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		await addRemoved({
			id: 'b',
			cid: '1000002',
			from: 'waitlist',
			restoreClosedAt: REMOVED_AT,
			restoreClosedReason: 'closed-by-admin'
		});
		const jira = fakeJira({ 'TRK-a': { status: 'Removed' }, 'TRK-b': { status: 'Removed' } });

		const result = await processRosterRemovals(db, rosterLarry().env, NOW);

		expect(result).toMatchObject({ restored: 0 });
		expect(jira.calls).toEqual([]);
		expect((await row('a')).status).toBe('removed');
		expect((await row('b')).status).toBe('removed');
	});

	it('restores an unfiled request here, without Jira', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist', jiraIssueKey: null });
		const jira = fakeJira({});

		expect(await processRosterRemovals(db, rosterLarry().env, NOW)).toMatchObject({ restored: 1 });

		expect(jira.calls).toEqual([]);
		const restored = await row('a');
		expect(restored.status).toBe('waitlist');
		expect(restored.rosterRemovedAt).toBeNull();
	});
});

describe('processRosterRemovals: Jira refusing a restore', () => {
	it('leaves the row as it was, tells the admins once, and clears that once it goes through', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		const { env, channel, direct } = rosterLarry();

		fakeJira({ 'TRK-a': { status: 'Removed' } }, { refuse: true });
		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({
			restored: 0,
			restoreRefused: 1
		});
		await processRosterRemovals(db, env, new Date(NOW.getTime() + 10 * 60_000));

		const waiting = await row('a');
		expect(waiting.status).toBe('removed');
		expect(waiting.rosterRemovedAt).toEqual(REMOVED_AT);
		expect(waiting.rosterRemovedFrom).toBe('waitlist');
		expect(waiting.restoreBy).toEqual(RESTORE_BY);
		expect(waiting.restoreRefusalToldAt).toEqual(NOW);
		expect(channel().map((m) => m.title)).toEqual(['Restore waiting on the board: Jo Rivera']);
		expect(channel()[0].fields.find((f) => f.name === 'Jira said')?.value).toContain(
			'No transition "Restore to Waitlist"'
		);
		expect(direct()).toEqual([]);

		fakeJira({ 'TRK-a': { status: 'Removed' } });
		expect(
			await processRosterRemovals(db, env, new Date(NOW.getTime() + 20 * 60_000))
		).toMatchObject({ restored: 1 });

		const restored = await row('a');
		expect(restored.status).toBe('waitlist');
		expect(restored.restoreRefusalToldAt).toBeNull();
		expect(channel().map((m) => m.title)).toEqual([
			'Restore waiting on the board: Jo Rivera',
			'Restored: Jo Rivera'
		]);
	});

	it("leaves the card's Teacher when Jira refuses a restore to Waitlist for an inactive teacher", async () => {
		await db.update(teachersTable).set({ status: 'loa' }).where(eq(teachersTable.cid, '2000001'));
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'in-training', teacher: 'QX' });
		const jira = fakeJira({ 'TRK-a': { status: 'Removed', teacher: 'QX' } }, { refuse: true });

		await processRosterRemovals(db, rosterLarry().env, NOW);
		await processRosterRemovals(db, rosterLarry().env, new Date(NOW.getTime() + 10 * 60_000));

		expect(jira.edits()).toEqual([]);
		expect(jira.teacher('TRK-a')).toBe('QX');
		expect((await row('a')).teacher).toBe('QX');
	});

	it('does not take another transition that reaches the stage, only "Restore to <stage>"', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		const jira = fakeJira(
			{ 'TRK-a': { status: 'Removed' } },
			{ offered: [{ name: 'Back to queue', to: 'Waitlist' }] }
		);

		expect(await processRosterRemovals(db, rosterLarry().env, NOW)).toMatchObject({
			restored: 0,
			restoreRefused: 1
		});
		expect(jira.moves()).toEqual([]);
		expect((await row('a')).status).toBe('removed');
	});
});

describe('processRosterRemovals: a card that left Removed by another route', () => {
	it('finishes a card moved by hand to In Training while the student is away, and keeps it in line', async () => {
		await addMember(db, { cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addRemoved({
			id: 'a',
			cid: '1000001',
			from: 'in-training',
			status: 'in-training',
			teacher: 'QX',
			announcedTeacher: 'QX'
		});
		const jira = fakeJira({ 'TRK-a': { status: 'In Training', teacher: 'QX' } });
		const { env, channel } = rosterLarry();

		const first = await processRosterRemovals(db, env, NOW);
		expect(first).toMatchObject({ finished: 1, removed: 0, due: 0 });

		const restored = await row('a');
		expect(restored.status).toBe('in-training');
		expect(restored.rosterRemovedAt).toBeNull();
		expect(restored.restoreBy).toBeNull();
		expect(restored.keptInLineAt).toEqual(NOW);
		expect(restored.keptInLineBy).toBeNull();
		expect(restored.announcedStatus).toBe('in-training');
		expect(restored.announcedTeacher).toBe('QX');
		expect(channel()[0].description).toContain('kept in line');

		// Not removed again for this departure, and finished once.
		const later = await processRosterRemovals(db, env, new Date(NOW.getTime() + 2 * DAY));
		expect(later).toMatchObject({ finished: 0, due: 0, removed: 0 });
		expect(jira.calls).toEqual([]);
		expect(channel()).toHaveLength(1);
		expect(await row('a')).toEqual(restored);
	});

	it('finishes a card a student is back for, without keeping it in line', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist', status: 'waitlist' });
		fakeJira({});

		expect(await processRosterRemovals(db, rosterLarry().env, NOW)).toMatchObject({ finished: 1 });
		expect((await row('a')).keptInLineAt).toBeNull();
	});

	it('closes the window of a card moved by hand to Withdrawn, and never restores it', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist', status: 'withdrawn' });
		const jira = fakeJira({ 'TRK-a': { status: 'Withdrawn' } });
		const { env, channel, direct } = rosterLarry();

		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({
			closedOnBoard: 1,
			restored: 0
		});
		await processRosterRemovals(db, env, new Date(NOW.getTime() + DAY));

		const closed = await row('a');
		expect(closed.status).toBe('withdrawn');
		expect(closed.restoreClosedAt).toEqual(NOW);
		expect(closed.restoreClosedReason).toBe('moved-on-board');
		expect(jira.calls).toEqual([]);
		expect(channel()).toEqual([]);
		expect(direct()).toEqual([]);
	});

	it('closes the window at Needs CATP, unless that is where it was removed from', async () => {
		await addMember(db, { cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addMember(db, { cid: '1000002', leftHomeAt: LEFT, removedAt: LEFT });
		await addRemoved({ id: 'a', cid: '1000001', from: 'rating-exam', status: 'needs-catp' });
		await addRemoved({ id: 'b', cid: '1000002', from: 'needs-catp', status: 'needs-catp' });
		fakeJira({});

		expect(await processRosterRemovals(db, rosterLarry().env, NOW)).toMatchObject({
			finished: 1,
			closedOnBoard: 1
		});

		expect((await row('a')).restoreClosedReason).toBe('moved-on-board');
		const restored = await row('b');
		expect(restored.restoreClosedAt).toBeNull();
		expect(restored.rosterRemovedAt).toBeNull();
		expect(restored.keptInLineAt).toEqual(NOW);
	});

	it('closes the window of a card moved to Audit or Completed, and leaves its stage', async () => {
		await addMember(db, { cid: '1000001', leftHomeAt: LEFT, removedAt: LEFT });
		await addMember(db, { cid: '1000002', leftHomeAt: LEFT, removedAt: LEFT });
		await addRemoved({
			id: 'a',
			cid: '1000001',
			from: 'rating-exam',
			status: 'certification-update'
		});
		await addRemoved({ id: 'b', cid: '1000002', from: 'rating-exam', status: 'completed' });
		const jira = fakeJira({});
		const { env, channel, direct } = rosterLarry();

		expect(await processRosterRemovals(db, env, NOW)).toMatchObject({ closedOnBoard: 2 });
		// Past restore_by, nothing expires them as "did not return".
		await processRosterRemovals(db, env, new Date(RESTORE_BY.getTime() + DAY));

		const audit = await row('a');
		expect(audit.status).toBe('certification-update');
		expect(audit.restoreClosedAt).toEqual(NOW);
		expect(audit.restoreClosedReason).toBe('moved-on-board');
		const completed = await row('b');
		expect(completed.status).toBe('completed');
		expect(completed.restoreClosedReason).toBe('moved-on-board');
		expect(jira.calls).toEqual([]);
		expect(channel()).toEqual([]);
		expect(direct()).toEqual([]);
	});
});

describe('processRosterRemovals: notices on restore', () => {
	it('tells the admins, the student, the teacher it was restored to and the examiner on the card', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'in-training', teacher: 'QX' });
		await addMember(db, { cid: '1000003', firstName: 'Ana', lastName: 'Ruiz' });
		await addRemoved({
			id: 'b',
			cid: '1000003',
			from: 'rating-exam',
			teacher: 'QX',
			reInstructor: 'QZ',
			createdAt: new Date('2026-09-02T00:00:00Z')
		});
		fakeJira({
			'TRK-a': { status: 'Removed', teacher: 'QX' },
			'TRK-b': { status: 'Removed', teacher: 'QX', reInstructor: 'QZ' }
		});
		const { env, channel, direct } = rosterLarry();

		await processRosterRemovals(db, env, NOW);

		expect(channel().map((m) => m.title)).toEqual(['Restored: Jo Rivera', 'Restored: Ana Ruiz']);
		expect(direct().map((m) => [m.cid, m.title])).toEqual([
			['1000001', 'Your training request is back'],
			['2000001', 'Jo Rivera is back in training with you'],
			['1000003', 'Your training request is back'],
			['2000002', "Ana Ruiz's request is back"]
		]);
	});

	it('names a student who chose email, or has no Discord account, as not told', async () => {
		await addMember(db, { cid: '1000001' });
		await addMember(db, { cid: '1000003' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		await addRemoved({
			id: 'b',
			cid: '1000003',
			from: 'waitlist',
			notificationPreference: 'email'
		});
		fakeJira({ 'TRK-a': { status: 'Removed' }, 'TRK-b': { status: 'Removed' } });
		const { env, channel, direct } = rosterLarry({ noAccount: ['1000001'] });

		await processRosterRemovals(db, env, NOW);

		expect(direct()).toEqual([]);
		expect(notTold(channel())).toEqual([
			'the student (no Discord account linked)',
			'the student (chose email)'
		]);
	});

	it('names a teacher with no Discord account, and whose message was refused', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'in-training', teacher: 'QX' });
		fakeJira({ 'TRK-a': { status: 'Removed', teacher: 'QX' } });
		const { env, channel, direct } = rosterLarry({ noAccount: ['2000001'], refuse: ['1000001'] });

		await processRosterRemovals(db, env, NOW);

		expect(direct()).toEqual([]);
		expect(notTold(channel())).toEqual([
			'the student (message refused), teacher QX (no Discord account linked)'
		]);
	});

	it('names initials that are nobody on the teacher roster', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'rating-exam', reInstructor: 'QQ' });
		fakeJira({ 'TRK-a': { status: 'Removed', reInstructor: 'QQ' } });
		const { env, channel, direct } = rosterLarry();

		await processRosterRemovals(db, env, NOW);

		expect(direct().map((m) => m.cid)).toEqual(['1000001']);
		expect(notTold(channel())).toEqual(['examiner QQ (not on the teacher roster)']);
	});

	it('messages the holder of the CID a request holds, not the older of a shared pair', async () => {
		await db.insert(teachersTable).values({
			cid: '2000003',
			roles: ['MTR'],
			joinedAt: new Date('2026-01-01T00:00:00Z')
		});
		await db
			.update(teachersTable)
			.set({ joinedAt: new Date('2026-05-01T00:00:00Z') })
			.where(eq(teachersTable.cid, '2000001'));
		await addMember(db, { cid: '2000003', firstName: 'Ana', lastName: 'Lind' });
		await addMember(db, { cid: '1000001' });
		await addMember(db, { cid: '1000003' });
		await addRemoved({
			id: 'a',
			cid: '1000001',
			from: 'in-training',
			teacher: 'QX',
			teacherCid: '2000001'
		});
		await addRemoved({
			id: 'b',
			cid: '1000003',
			from: 'rating-exam',
			reInstructor: 'QX',
			reInstructorCid: '2000001',
			createdAt: new Date('2026-09-02T00:00:00Z')
		});
		fakeJira(
			{
				'TRK-a': { status: 'Removed', teacher: 'QX' },
				'TRK-b': { status: 'Removed', reInstructor: 'QX' }
			},
			{ users: usersWithInitials({ '2000001': 'QX', '2000002': 'QZ', '2000003': 'QX' }) }
		);
		const { env, direct } = rosterLarry();

		await processRosterRemovals(db, env, NOW);

		expect(direct().map((m) => m.cid)).toEqual(['1000001', '2000001', '1000003', '2000001']);
	});

	it('messages nobody, and restores nothing, while a teacher could not be looked up', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'in-training', teacher: 'QX' });
		// Not the teacher on the card: any failure leaves who a card names unknown.
		const jira = fakeJira(
			{ 'TRK-a': { status: 'Removed', teacher: 'QX' } },
			{ users: { ...users, '2000002': 500 } }
		);
		const { env, channel, direct } = rosterLarry();

		await expect(processRosterRemovals(db, env, NOW)).rejects.toBeInstanceOf(InitialsUnavailable);

		expect(direct()).toEqual([]);
		expect(channel()).toEqual([]);
		expect(jira.calls).toEqual([]);
		expect((await row('a')).status).toBe('removed');
	});
});

describe('after a restore, the announcements', () => {
	it('announce nothing for a restore to Needs CATP', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'needs-catp' });
		fakeJira({ 'TRK-a': { status: 'Removed' } });
		const { env, channel, posted } = rosterLarry();

		await processRosterRemovals(db, env, NOW);
		const told = channel().length;
		await announceArrivals(db, env);

		expect(channel().slice(told)).toEqual([]);
		expect(posted()).toEqual([]);
	});

	it('make a fresh exam post for an unclaimed Rating Exam', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({
			id: 'a',
			cid: '1000001',
			from: 'rating-exam',
			teacher: 'QX',
			examMessageId: 'old',
			examMessageStatus: 'waiting'
		});
		fakeJira({ 'TRK-a': { status: 'Removed', teacher: 'QX' } });
		const { env, posted } = rosterLarry();

		await processRosterRemovals(db, env, NOW);
		const restored = await row('a');
		expect(restored.examMessageId).toBeNull();
		expect(restored.examMessageStatus).toBeNull();

		await announceArrivals(db, env);

		expect(posted()).toHaveLength(1);
		expect((await row('a')).examMessageId).toBe('m1');
	});

	it('make no post for a claimed Rating Exam', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({
			id: 'a',
			cid: '1000001',
			from: 'rating-exam',
			teacher: 'QX',
			reInstructor: 'QZ'
		});
		fakeJira({ 'TRK-a': { status: 'Removed', teacher: 'QX', reInstructor: 'QZ' } });
		const { env, posted } = rosterLarry();

		await processRosterRemovals(db, env, NOW);
		await announceArrivals(db, env);

		expect(posted()).toEqual([]);
		expect((await row('a')).reInstructor).toBe('QZ');
	});
});

describe('a student who leaves again after a restore', () => {
	it('is removed again, with a new left_home_at and restore_by', async () => {
		await addMember(db, { cid: '1000001' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		const jira = fakeJira({ 'TRK-a': { status: 'Removed' } });
		const { env } = rosterLarry();

		await processRosterRemovals(db, env, NOW);
		expect((await row('a')).status).toBe('waitlist');

		const leftAgain = new Date(NOW.getTime() + 3 * DAY);
		await db
			.update(rosterMembersTable)
			.set({ leftHomeAt: leftAgain, removedAt: leftAgain })
			.where(eq(rosterMembersTable.cid, '1000001'));

		const later = new Date(leftAgain.getTime() + DAY + 60_000);
		expect(await processRosterRemovals(db, env, later)).toMatchObject({ removed: 1 });
		expect(jira.moves()).toHaveLength(2);

		const again = await row('a');
		expect(again.status).toBe('removed');
		expect(again.rosterRemovedAt).toEqual(later);
		expect(again.leftHomeAt).toEqual(leftAgain);
		expect(again.restoreBy).toEqual(new Date(leftAgain.getTime() + 30 * DAY));
	});
});

describe('processRosterRemovals: expire a window that ran out', () => {
	const PAST = new Date(RESTORE_BY.getTime() + 1000);
	const BEFORE = new Date(RESTORE_BY.getTime() - 1000);

	beforeEach(async () => {
		await addMember(db, { cid: '1000001', membership: 'visit', leftHomeAt: LEFT });
	});

	it('closes a window one second past, tells the admins once, and leaves Jira and the student alone', async () => {
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		const jira = fakeJira({ 'TRK-a': { status: 'Removed' } });
		const { env, channel, direct } = rosterLarry();

		expect(await processRosterRemovals(db, env, PAST)).toMatchObject({ expired: 1 });

		const closed = await row('a');
		expect(closed.restoreClosedAt).toEqual(PAST);
		expect(closed.restoreClosedReason).toBe('expired');
		expect(closed.status).toBe('removed');
		expect(jira.calls).toEqual([]);
		expect(direct()).toEqual([]);
		expect(channel()).toHaveLength(1);
		expect(channel()[0].description).toBe(
			'Jo Rivera (1000001) did not return to the ZID home roster by November 19, 2026; their Simple Local Control (S-LC) request is closed for good.'
		);

		const later = new Date(PAST.getTime() + 10 * 60_000);
		expect(await processRosterRemovals(db, env, later)).toMatchObject({ expired: 0 });
		expect(channel()).toHaveLength(1);
		expect((await row('a')).restoreClosedAt).toEqual(PAST);
	});

	it('leaves a window one second before open', async () => {
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		fakeJira({ 'TRK-a': { status: 'Removed' } });
		const { env, channel } = rosterLarry();

		expect(await processRosterRemovals(db, env, BEFORE)).toMatchObject({ expired: 0 });

		expect((await row('a')).restoreClosedAt).toBeNull();
		expect(channel()).toEqual([]);
	});

	it('restores a student who is back on the pass restore_by passes, rather than expiring them', async () => {
		await db
			.update(rosterMembersTable)
			.set({ membership: 'home', leftHomeAt: null })
			.where(eq(rosterMembersTable.cid, '1000001'));
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		fakeJira({ 'TRK-a': { status: 'Removed' } });
		const { env, channel } = rosterLarry();

		expect(await processRosterRemovals(db, env, PAST)).toMatchObject({ restored: 1, expired: 0 });

		const restored = await row('a');
		expect(restored.status).toBe('waitlist');
		expect(restored.restoreClosedAt).toBeNull();
		expect(channel().map((m) => m.title)).toEqual(['Restored: Jo Rivera']);
	});

	it('keeps a returned student whose restore Jira refuses in the window past restore_by, until Jira accepts', async () => {
		await db
			.update(rosterMembersTable)
			.set({ membership: 'home', leftHomeAt: null })
			.where(eq(rosterMembersTable.cid, '1000001'));
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		const { env, channel } = rosterLarry();

		fakeJira({ 'TRK-a': { status: 'Removed' } }, { refuse: true });
		expect(await processRosterRemovals(db, env, PAST)).toMatchObject({
			restored: 0,
			restoreRefused: 1,
			expired: 0
		});

		const waiting = await row('a');
		expect(waiting.status).toBe('removed');
		expect(waiting.restoreClosedAt).toBeNull();
		expect(channel().map((m) => m.title)).toEqual(['Restore waiting on the board: Jo Rivera']);

		fakeJira({ 'TRK-a': { status: 'Removed' } });
		const later = new Date(PAST.getTime() + DAY);
		expect(await processRosterRemovals(db, env, later)).toMatchObject({
			restored: 1,
			expired: 0
		});

		const restored = await row('a');
		expect(restored.status).toBe('waitlist');
		expect(restored.restoreClosedAt).toBeNull();
		expect(channel().map((m) => m.title)).toEqual([
			'Restore waiting on the board: Jo Rivera',
			'Restored: Jo Rivera'
		]);
	});

	it('lets the student enroll again, at the back of the line', async () => {
		await addMember(db, { cid: '1000003' });
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		await db.insert(enrollmentsTable).values({
			id: 'w',
			cid: '1000003',
			course: 'S-LC',
			submittedName: 'Ana Ruiz',
			createdAt: new Date('2026-09-10T00:00:00Z')
		});
		fakeJira({ 'TRK-a': { status: 'Removed' } });
		expect((await openRequest(db, '1000001'))?.id).toBe('a');

		await processRosterRemovals(db, rosterLarry().env, PAST);

		expect(await openRequest(db, '1000001')).toBeNull();
		await db.insert(enrollmentsTable).values({
			id: 'n',
			cid: '1000001',
			course: 'S-LC',
			submittedName: 'Jo Rivera',
			createdAt: PAST
		});
		expect(await getWaitlistPosition(db, await row('n'))).toEqual({ ahead: 1, waiting: 2 });
	});

	it('never removes or restores a closed request again', async () => {
		await addRemoved({ id: 'a', cid: '1000001', from: 'waitlist' });
		const jira = fakeJira({ 'TRK-a': { status: 'Removed' } });
		await processRosterRemovals(db, rosterLarry().env, PAST);
		await db
			.update(rosterMembersTable)
			.set({ membership: 'home', leftHomeAt: null })
			.where(eq(rosterMembersTable.cid, '1000001'));

		await processRosterRemovals(db, rosterLarry().env, new Date(PAST.getTime() + DAY));

		expect(jira.calls).toEqual([]);
		expect((await row('a')).status).toBe('removed');
	});
});

describe('processRosterRemovals: clear kept in line for a student back home', () => {
	const KEPT = new Date('2026-10-10T00:00:00Z');

	async function addKept(id: string, cid: string, overrides: Partial<InsertEnrollment> = {}) {
		await db.insert(enrollmentsTable).values({
			id,
			cid,
			course: 'S-LC',
			status: 'waitlist',
			submittedName: 'Jo Rivera',
			createdAt: CREATED,
			keptInLineAt: KEPT,
			keptInLineBy: '1999999',
			...overrides
		});
	}

	it('clears it on the next pass, and the student is then removed after 24 hours away', async () => {
		await addMember(db, { cid: '1000001' });
		await addKept('a', '1000001');

		expect(await processRosterRemovals(db, undefined, NOW)).toMatchObject({
			keptInLineCleared: 1
		});
		const cleared = await row('a');
		expect(cleared.keptInLineAt).toBeNull();
		expect(cleared.keptInLineBy).toBeNull();

		// Away again: the exemption is gone, so 24 hours later the request comes off.
		const leftAgain = new Date(NOW.getTime() + DAY);
		await db
			.update(rosterMembersTable)
			.set({ membership: 'visit', leftHomeAt: leftAgain })
			.where(eq(rosterMembersTable.cid, '1000001'));
		const later = new Date(leftAgain.getTime() + DAY + 60_000);
		// A removal reads teachers' initials, so this pass needs identity.
		expect(await processRosterRemovals(db, IDENTITY_ENV, later)).toMatchObject({
			keptInLineCleared: 0,
			due: 1,
			removed: 1
		});
		expect((await row('a')).rosterRemovedAt).toEqual(later);
	});

	it('leaves it kept while the student is still away', async () => {
		await addMember(db, { cid: '1000001', membership: 'visit', leftHomeAt: LEFT });
		await addKept('a', '1000001');

		expect(await processRosterRemovals(db, undefined, NOW)).toMatchObject({
			keptInLineCleared: 0
		});

		const kept = await row('a');
		expect(kept.keptInLineAt).toEqual(KEPT);
		expect(kept.keptInLineBy).toBe('1999999');
	});

	it('clears one the board kept (no admin) and leaves a closed request alone', async () => {
		await addMember(db, { cid: '1000001' });
		await addMember(db, { cid: '1000003' });
		await addKept('a', '1000001', { keptInLineBy: null });
		await addKept('b', '1000003', { status: 'withdrawn', withdrawnAt: KEPT });

		expect(await processRosterRemovals(db, undefined, NOW)).toMatchObject({
			keptInLineCleared: 1
		});

		expect((await row('a')).keptInLineAt).toBeNull();
		expect((await row('b')).keptInLineAt).toEqual(KEPT);
	});
});
