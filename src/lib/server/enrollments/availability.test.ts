import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { activityLogTable } from '$lib/db/schema/activity-log';
import {
	enrollmentsTable,
	type Enrollment,
	type InsertEnrollment
} from '$lib/db/schema/enrollments';
import { JIRA_FIELDS, JIRA_NOTIFICATION_OPTIONS } from '$lib/server/jira/fields';
import { identityReads } from '$lib/server/teachers';
import { testDb } from '$lib/server/test-db';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside } from '$lib/testing/identity';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { seedStudent, TEACHER } from '$lib/testing/seed';
import {
	AVAILABILITY_CLOSED,
	availabilitySaved,
	saveAvailability,
	type AvailabilityActor
} from './availability';

const STUDENT_ACTOR: AvailabilityActor = { kind: 'student' };
const ADMIN_ACTOR: AvailabilityActor = { kind: 'admin', name: 'Pat Admin' };

let db: Database;

beforeEach(() => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const CARD_STATUS: Record<string, string> = {
	waitlist: 'Waitlist',
	'in-training': 'In Training',
	'needs-catp': 'Needs CATP'
};

/** The student, their teacher, TRK beside identity, and larry. */
async function setUp(
	request: Partial<InsertEnrollment> = {},
	options: { teacher?: null; noAccount?: string[]; larryDown?: boolean; card?: boolean } = {}
) {
	const { users } = await seedStudent(db, {
		request: { availability: 'Weekends', ...request },
		...(options.teacher === null ? { teacher: null } : {})
	});
	const trk = fakeBoard(
		options.card === false
			? {}
			: {
					'TRK-1': {
						status: CARD_STATUS[request.status ?? 'in-training'] ?? 'In Training',
						fields: { [JIRA_FIELDS.availability]: 'Weekends' }
					}
				}
	);
	const larry = fakeLarry({ noAccount: options.noAccount });
	if (options.larryDown) larry.refuse('enqueueDirect');
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
	const env = { ...JIRA_ENV, ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
	return { trk, larry, env };
}

const row = async (): Promise<Enrollment> =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'req-1') }))!;

async function save(
	env: Partial<Env>,
	text: unknown,
	actor: AvailabilityActor = STUDENT_ACTOR,
	enrollment?: Enrollment,
	contact?: unknown
) {
	return saveAvailability(
		db,
		env,
		enrollment ?? (await row()),
		text,
		actor,
		identityReads(env),
		contact
	);
}

describe('saveAvailability: contact', () => {
	const email = { id: JIRA_NOTIFICATION_OPTIONS.email };

	it('changes contact alone: one card write, the row read back, the teacher told', async () => {
		const { env, trk, larry } = await setUp({ notificationPreference: 'discord' });

		const result = await save(env, 'Weekends', ADMIN_ACTOR, undefined, 'email');

		expect(result).toEqual({ ok: true, changed: true, told: 'Sam Teacher' });
		expect(trk.writes('TRK-1')).toEqual([{ [JIRA_FIELDS.notificationPreference]: email }]);
		expect((await row()).notificationPreference).toBe('email');
		expect((await row()).availability).toBe('Weekends');
		expect(larry.direct).toHaveLength(1);
		expect(larry.direct[0]).toMatchObject({ cid: TEACHER.cid });
		const embed = JSON.stringify(larry.direct[0]);
		expect(embed).toContain('now prefers to be contacted by Email.');
		expect(embed).not.toContain('Weekends');
		expect(trk.comments('TRK-1')).toEqual([
			'Contact edited by Pat Admin. (through training.flyindycenter.com)'
		]);
	});

	it('words a Discord contact as a Discord message', async () => {
		const { env, larry } = await setUp({ notificationPreference: 'email' });

		await save(env, 'Weekends', STUDENT_ACTOR, undefined, 'discord');

		expect(larry.direct).toHaveLength(1);
		expect(JSON.stringify(larry.direct[0])).toContain(
			'now prefers to be contacted by Discord message.'
		);
	});

	it('does not tell the teacher of their own contact change, as a teacher or an admin', async () => {
		const { env, larry } = await setUp({ notificationPreference: 'discord' });
		const teacher: AvailabilityActor = { kind: 'teacher', name: 'Sam Teacher', cid: TEACHER.cid };
		const both: AvailabilityActor = { kind: 'admin', name: 'Sam Teacher', cid: TEACHER.cid };

		expect(await save(env, 'Weekends', teacher, undefined, 'email')).toMatchObject({ told: null });
		expect(await save(env, 'Weekends', both, undefined, 'discord')).toMatchObject({ told: null });
		expect(larry.direct).toHaveLength(0);
	});

	it('changes both in the same card write, and tells the teacher the availability', async () => {
		const { env, trk, larry } = await setUp({ notificationPreference: 'discord' });

		const result = await save(env, 'Weeknights', ADMIN_ACTOR, undefined, 'email');

		expect(result).toMatchObject({ ok: true, told: 'Sam Teacher' });
		expect(trk.writes('TRK-1')).toHaveLength(1);
		expect(trk.writes('TRK-1')[0]).toMatchObject({
			[JIRA_FIELDS.availability]: { type: 'doc' },
			[JIRA_FIELDS.notificationPreference]: email
		});
		expect((await row()).availability).toBe('Weeknights');
		expect((await row()).notificationPreference).toBe('email');
		expect(larry.direct).toHaveLength(1);
		expect(trk.comments('TRK-1')).toEqual([
			'Availability and contact edited by Pat Admin. (through training.flyindycenter.com)'
		]);
	});

	it('changes availability alone when contact is as it was, writing no contact', async () => {
		const { env, trk } = await setUp({ notificationPreference: 'discord' });

		await save(env, 'Weeknights', ADMIN_ACTOR, undefined, 'discord');

		expect(Object.keys(trk.writes('TRK-1')[0])).toEqual([JIRA_FIELDS.availability]);
		expect((await row()).notificationPreference).toBe('discord');
	});

	it('logs a changed availability on the student, under who changed it, without the text', async () => {
		const { env } = await setUp({ notificationPreference: 'discord' });

		await save(env, 'Weeknights');
		// Contact alone, and the same text again, log nothing.
		await save(env, 'Weeknights', STUDENT_ACTOR, undefined, 'email');
		await save(env, 'Weeknights');

		const student = (await row()).cid;
		const logged = await db
			.select()
			.from(activityLogTable)
			.where(eq(activityLogTable.event, 'request.availability'));
		expect(logged).toHaveLength(1);
		expect(logged[0]).toMatchObject({
			cid: student,
			event: 'request.availability',
			actor: student,
			detail: { note: 'S-GC' }
		});
	});

	it('changes nothing when both are as they were', async () => {
		const { env, trk } = await setUp({ notificationPreference: 'discord' });

		expect(await save(env, 'Weekends', ADMIN_ACTOR, undefined, 'discord')).toMatchObject({
			ok: true,
			changed: false
		});
		expect(trk.calls).toHaveLength(0);
	});

	it('refuses a contact that is neither Discord nor Email', async () => {
		const { env, trk } = await setUp({ notificationPreference: 'discord' });

		expect(await save(env, 'Weekends', ADMIN_ACTOR, undefined, 'carrier pigeon')).toEqual({
			ok: false,
			status: 400,
			message: 'Choose Discord or Email.'
		});
		expect(trk.calls).toHaveLength(0);
	});

	it('changes neither when Jira is down', async () => {
		const { env, trk } = await setUp({ notificationPreference: 'discord' });
		trk.fail(() => true, 'down');

		expect(await save(env, 'Weeknights', ADMIN_ACTOR, undefined, 'email')).toMatchObject({
			ok: false,
			status: 502
		});
		expect((await row()).availability).toBe('Weekends');
		expect((await row()).notificationPreference).toBe('discord');
	});

	it('saves both on the row alone when there is no card', async () => {
		const { env, trk } = await setUp({ jiraIssueKey: null, notificationPreference: 'discord' });

		await save(env, 'Weeknights', ADMIN_ACTOR, undefined, 'email');

		expect(trk.calls).toHaveLength(0);
		expect((await row()).notificationPreference).toBe('email');
		expect((await row()).availability).toBe('Weeknights');
	});

	it('does not tell the teacher when they made the change, but notes it by name', async () => {
		const { env, trk, larry } = await setUp();
		const teacher: AvailabilityActor = { kind: 'teacher', name: 'Sam Teacher', cid: TEACHER.cid };

		expect(await save(env, 'Weeknights', teacher)).toMatchObject({ ok: true, told: null });

		expect(larry.direct).toHaveLength(0);
		expect(trk.comments('TRK-1')).toEqual([
			'Availability edited by Sam Teacher. (through training.flyindycenter.com)'
		]);
	});

	it('does not tell the teacher when an admin who is that teacher made it', async () => {
		const { env, larry } = await setUp();
		const both: AvailabilityActor = { kind: 'admin', name: 'Sam Teacher', cid: TEACHER.cid };

		expect(await save(env, 'Weeknights', both)).toMatchObject({ ok: true, told: null });
		expect(larry.direct).toHaveLength(0);
	});
});

describe('saveAvailability: which statuses', () => {
	for (const status of ['waitlist', 'in-training', 'needs-catp'] as const) {
		it(`saves at ${status}`, async () => {
			const { env, trk } = await setUp({ status });

			expect(await save(env, 'Weeknights after 7pm')).toMatchObject({ ok: true });

			expect((await row()).availability).toBe('Weeknights after 7pm');
			expect(trk.writes('TRK-1')).toHaveLength(1);
		});
	}

	for (const status of ['rating-exam', 'certification-update', 'completed', 'removed'] as const) {
		it(`refuses at ${status}, writing nothing`, async () => {
			const { env, trk, larry } = await setUp({ status });

			expect(await save(env, 'Weeknights after 7pm')).toEqual({
				ok: false,
				status: 404,
				message: AVAILABILITY_CLOSED
			});

			expect((await row()).availability).toBe('Weekends');
			expect(trk.calls).toHaveLength(0);
			expect(larry.direct).toHaveLength(0);
		});
	}

	it('says the request is no longer open once it is withdrawn', async () => {
		const { env, trk } = await setUp({ withdrawnAt: new Date('2026-11-01T00:00:00Z') });

		expect(await save(env, 'Weeknights')).toMatchObject({
			ok: false,
			message: AVAILABILITY_CLOSED
		});
		expect(trk.calls).toHaveLength(0);
	});

	it('refuses while the request is paused by a roster removal', async () => {
		const { env, trk } = await setUp({
			status: 'removed',
			rosterRemovedAt: new Date('2026-10-21T16:00:00Z'),
			rosterRemovedFrom: 'in-training',
			restoreBy: new Date('2026-11-19T15:00:00Z')
		});

		expect(await save(env, 'Weeknights')).toMatchObject({
			ok: false,
			message: AVAILABILITY_CLOSED
		});
		expect(trk.calls).toHaveLength(0);
	});
});

describe('saveAvailability: what is typed', () => {
	it('refuses nothing, or only spaces', async () => {
		const { env, trk } = await setUp();

		for (const text of ['', '   \n ', undefined]) {
			expect(await save(env, text)).toEqual({
				ok: false,
				status: 400,
				message: 'Tell us roughly when you are available to train.'
			});
		}
		expect(trk.calls).toHaveLength(0);
		expect((await row()).availability).toBe('Weekends');
	});

	it('refuses more than 1,000 characters, and takes exactly 1,000', async () => {
		const { env } = await setUp();

		expect(await save(env, 'x'.repeat(1001))).toEqual({
			ok: false,
			status: 400,
			message: 'Keep this under 1000 characters.'
		});
		expect(await save(env, 'x'.repeat(1000))).toMatchObject({ ok: true });
	});

	it('keeps what was typed, trimmed', async () => {
		const { env, trk } = await setUp();

		await save(env, '  Tuesdays, 7pm eastern \n');

		expect((await row()).availability).toBe('Tuesdays, 7pm eastern');
		expect(trk.writes('TRK-1')[0][JIRA_FIELDS.availability]).toMatchObject({ type: 'doc' });
	});
});

describe('saveAvailability: the card', () => {
	it('writes the card first, then reads it back onto the row', async () => {
		const { env, trk } = await setUp();

		await save(env, 'Weeknights after 7pm');

		expect(trk.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
		expect(trk.calls.findIndex((call) => call.method === 'PUT')).toBeLessThan(
			trk.calls.findIndex((call, i) => i > 0 && call.method === 'GET')
		);
		expect((await row()).availability).toBe('Weeknights after 7pm');
	});

	it('changes nothing when Jira refuses, and says so as every card step does', async () => {
		const { env, trk, larry } = await setUp();
		trk.fail((call) => call.method === 'PUT', 400, 'Field is read only');

		const result = await save(env, 'Weeknights');

		expect(result).toEqual({
			ok: false,
			status: 502,
			message:
				'Jira would not accept that for TRK-1, so nothing has changed. A training admin can see why on the card.'
		});
		expect((await row()).availability).toBe('Weekends');
		expect(larry.direct).toHaveLength(0);
	});

	it('changes nothing when Jira is down', async () => {
		const { env, trk, larry } = await setUp();
		trk.fail(() => true, 'down');

		expect(await save(env, 'Weeknights')).toMatchObject({ ok: false, status: 502 });
		expect((await row()).availability).toBe('Weekends');
		expect(larry.direct).toHaveLength(0);
	});

	it('changes nothing when Jira is not set up here', async () => {
		const { larry } = await setUp();
		const env = { ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;

		expect(await save(env, 'Weeknights')).toMatchObject({
			ok: false,
			status: 502,
			message: expect.stringContaining('Jira is not set up')
		});
		expect((await row()).availability).toBe('Weekends');
	});

	it('saves the row alone for a request not filed yet, which the filing then carries', async () => {
		const { env, trk, larry } = await setUp({ jiraIssueKey: null });

		expect(await save(env, 'Weeknights')).toMatchObject({ ok: true });

		expect((await row()).availability).toBe('Weeknights');
		expect(trk.calls).toHaveLength(0);
		expect(larry.direct).toHaveLength(1);
	});

	it('leaves the card without a note when the student saves it', async () => {
		const { env, trk } = await setUp();

		await save(env, 'Weeknights');

		expect(trk.comments('TRK-1')).toEqual([]);
	});

	it("notes an admin's change on the card with their name", async () => {
		const { env, trk } = await setUp();

		await save(env, 'Weeknights', ADMIN_ACTOR);

		expect(trk.comments('TRK-1')).toEqual([
			'Availability edited by Pat Admin. (through training.flyindycenter.com)'
		]);
	});

	it('does not note an admin’s change on a request with no card', async () => {
		const { env } = await setUp({ jiraIssueKey: null });

		expect(await save(env, 'Weeknights', ADMIN_ACTOR)).toMatchObject({ ok: true });
	});

	it('is last save wins: a second save over the first lands', async () => {
		const { env } = await setUp();
		const loaded = await row();

		await save(env, 'First', STUDENT_ACTOR, loaded);
		await save(env, 'Second', ADMIN_ACTOR, loaded);

		expect((await row()).availability).toBe('Second');
	});
});

describe('saveAvailability: the teacher is told', () => {
	it('messages the assigned teacher on Discord with the new text, whatever it was', async () => {
		const { env, larry } = await setUp();

		const result = await save(env, 'Weeknights after 7pm');

		expect(result).toMatchObject({ ok: true, told: 'Sam Teacher' });
		expect(larry.direct).toHaveLength(1);
		expect(larry.direct[0]).toMatchObject({ cid: TEACHER.cid });
		const embed = JSON.stringify(larry.direct[0]);
		expect(embed).toContain('Weeknights after 7pm');
		expect(embed).not.toContain('Weekends');
	});

	it('names no one for a teacher with no name and no initials, never their CID', async () => {
		const { users } = await seedStudent(db, {
			request: { availability: 'Weekends', teacher: TEACHER.cid },
			teacher: { initials: null },
			teacherMember: null
		});
		const trk = fakeBoard({
			'TRK-1': { status: 'In Training', fields: { [JIRA_FIELDS.availability]: 'Weekends' } }
		});
		const larry = fakeLarry();
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
		const env = { ...JIRA_ENV, ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;

		const result = await save(env, 'Weeknights');

		expect(larry.direct).toHaveLength(1);
		expect(result).toEqual({ ok: true, changed: true, told: null });
		expect(availabilitySaved(null, result.ok ? result.told : null)).toBe('Saved.');
	});

	it('says who changed it when an admin did', async () => {
		const { env, larry } = await setUp();

		await save(env, 'Weeknights', ADMIN_ACTOR);

		expect(JSON.stringify(larry.direct[0])).toContain('Pat Admin');
	});

	it('tells nobody when the text is the same', async () => {
		const { env, larry, trk } = await setUp();

		expect(await save(env, '  Weekends ')).toMatchObject({ ok: true, told: null });

		expect(larry.direct).toHaveLength(0);
		expect(trk.calls).toHaveLength(0);
	});

	it('tells nobody when there is no teacher', async () => {
		const { env, larry } = await setUp({ teacher: null, status: 'waitlist' }, { teacher: null });

		expect(await save(env, 'Weeknights')).toMatchObject({ ok: true, told: null });

		expect(larry.direct).toHaveLength(0);
		expect((await row()).availability).toBe('Weeknights');
	});

	it('saves, and says nobody was told, when larry is down', async () => {
		const { env, larry } = await setUp({}, { larryDown: true });

		expect(await save(env, 'Weeknights')).toEqual({ ok: true, changed: true, told: null });

		expect((await row()).availability).toBe('Weeknights');
		expect(larry.calls.filter((call) => call.refused)).toHaveLength(1);
	});

	it('saves, and says nobody was told, when the teacher has no Discord account', async () => {
		const { env } = await setUp({}, { noAccount: [TEACHER.cid] });

		expect(await save(env, 'Weeknights')).toMatchObject({ ok: true, told: null });
	});

	it('saves when larry is not bound at all', async () => {
		const { env } = await setUp();
		delete (env as { LARRY?: unknown }).LARRY;

		expect(await save(env, 'Weeknights')).toMatchObject({ ok: true, told: null });
	});

	it('tells nobody when Jira refused', async () => {
		const { env, trk, larry } = await setUp();
		trk.fail((call) => call.method === 'PUT', 400);

		await save(env, 'Weeknights');

		expect(larry.direct).toHaveLength(0);
	});
});
