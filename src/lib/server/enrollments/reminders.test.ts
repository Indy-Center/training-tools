import { beforeEach, describe, expect, it } from 'vitest';
import type { ChannelSend } from '@indy-center/indy-larry-worker';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { fakeLarry } from '$lib/testing/larry';
import { requestOnFile } from '$lib/testing/seed';
import { sendVatusaReminders } from './reminders';

const NOW = new Date('2026-10-01T16:00:00Z');
/** The same facility day as NOW: the `assigned` reminder is due. */
const ASSIGNED_ON = '2026-10-01';
const STUDENT = '1000001';

let db: Database;

beforeEach(async () => {
	db = testDb();
	await db.insert(rosterMembersTable).values({
		cid: STUDENT,
		firstName: 'Jo',
		lastName: 'Rivera',
		rating: 2,
		ratingShort: 'S1',
		membership: 'home',
		facility: 'ZID',
		data: {} as never
	});
});

async function addRequest(overrides: Partial<InsertEnrollment> = {}) {
	await db.insert(enrollmentsTable).values({
		id: 'a',
		cid: STUDENT,
		course: 'S-LC',
		status: 'waitlist',
		submittedName: 'Jo Rivera',
		vatusaAssignedOn: ASSIGNED_ON,
		...overrides
	});
}

const reminded = async () => (await requestOnFile(db, 'a')).vatusaReminder;

/**
 * Larry: how it answers a private message to the student, and whether it
 * refuses channel notices. `direct()` is each private message it queued;
 * `channel()` every notice it was handed, refused ones included.
 */
function larryAnswering(answer: 'queued' | 'no-account' | 'throws', refuse = false) {
	const larry = fakeLarry({ noAccount: answer === 'no-account' ? [STUDENT] : [] });
	if (answer === 'throws') larry.refuse('enqueueDirect', () => true, 'identity is down');
	if (refuse) larry.refuse('enqueue', () => true, 'refused');
	const env = { LARRY: larry.binding } as unknown as Partial<Env>;
	const direct = () =>
		larry.direct.map((message) => ({ cid: message.cid, title: message.embeds![0].title }));
	const channel = () =>
		larry.calls
			.filter((call) => call.method === 'enqueue')
			.map((call) => {
				const message = call.request as ChannelSend;
				const { title, description } = message.embeds![0];
				return { channel: message.channel, title, description };
			});
	return { env, direct, channel };
}

const UNDELIVERED = {
	channel: 'training-admin-alerts',
	title: 'Could not message Jo Rivera about their VATUSA course',
	description:
		'Jo Rivera has no Discord account linked, so this was not sent. Please pass it on another way.'
};

describe('sendVatusaReminders', () => {
	it('messages the student by CID, once', async () => {
		await addRequest();
		const { env, direct, channel } = larryAnswering('queued');

		expect(await sendVatusaReminders(db, env, NOW)).toEqual({ pending: 1, sent: 1 });
		expect(await sendVatusaReminders(db, env, NOW)).toEqual({ pending: 1, sent: 0 });

		expect(direct()).toEqual([
			{ cid: STUDENT, title: 'Your VATUSA Academy course has been assigned' }
		]);
		expect(channel()).toEqual([]);
		expect(await reminded()).toBe('assigned');
	});

	it('messages a student who is not on the roster mirror', async () => {
		await addRequest({ cid: '1000009' });
		const { env, direct } = larryAnswering('queued');

		await sendVatusaReminders(db, env, NOW);

		expect(direct().map((message) => message.cid)).toEqual(['1000009']);
	});

	it('hands the reminder to the training admins when the student has no account', async () => {
		await addRequest();
		const { env, channel } = larryAnswering('no-account');

		expect(await sendVatusaReminders(db, env, NOW)).toEqual({ pending: 1, sent: 1 });
		await sendVatusaReminders(db, env, NOW);

		expect(channel()).toEqual([UNDELIVERED]);
		expect(await reminded()).toBe('assigned');
	});

	it('is put back when the notice to the training admins fails too, and goes next pass', async () => {
		await addRequest();

		expect(await sendVatusaReminders(db, larryAnswering('no-account', true).env, NOW)).toEqual({
			pending: 1,
			sent: 0
		});
		expect(await reminded()).toBeNull();

		const { env, channel } = larryAnswering('no-account');
		expect(await sendVatusaReminders(db, env, NOW)).toEqual({ pending: 1, sent: 1 });
		expect(channel()).toEqual([UNDELIVERED]);
	});

	// larry throws while identity or VATUSA cannot be asked: that is not "no account".
	it('is put back, and nobody else is told, when larry cannot look the student up', async () => {
		await addRequest();
		const { env, channel } = larryAnswering('throws');

		expect(await sendVatusaReminders(db, env, NOW)).toEqual({ pending: 1, sent: 0 });

		expect(channel()).toEqual([]);
		expect(await reminded()).toBeNull();
	});

	it('still tells the training admins the time is up for a student with no account', async () => {
		await addRequest({ vatusaAssignedOn: '2026-09-01', vatusaReminder: '16-days-left' });
		const { env, channel } = larryAnswering('no-account');

		await sendVatusaReminders(db, env, NOW);

		expect(channel().map((notice) => notice.title)).toEqual([
			'Could not message Jo Rivera about their VATUSA course',
			'VATUSA course overdue: Jo Rivera'
		]);
		expect(await reminded()).toBe('expired');
	});

	it('does not say the time is up while the notice that the student was not told fails', async () => {
		await addRequest({ vatusaAssignedOn: '2026-09-01', vatusaReminder: '16-days-left' });
		const { env, channel } = larryAnswering('no-account', true);

		await sendVatusaReminders(db, env, NOW);

		// The one that was refused, and not the overdue notice after it.
		expect(channel()).toEqual([UNDELIVERED]);
		expect(await reminded()).toBe('16-days-left');
	});
});
