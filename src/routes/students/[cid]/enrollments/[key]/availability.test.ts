import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { STUDENT, TEACHER, seedStudent } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { JIRA_FIELDS, JIRA_NOTIFICATION_OPTIONS } from '$lib/server/jira/fields';
import { actions, load } from './+page.server';

/**
 * Editing a student's availability and contact from their request's page:
 * who may (a training admin, and the request's assigned teacher), at which
 * statuses, and what a save does. In-memory D1; identity, Jira, the CMS and
 * VATUSA faked at `fetch`, larry at its binding. Every person is made up.
 */

const NOW = new Date('2026-11-20T18:00:00Z');
const COVER = { cid: '1000002', initials: 'CV' };
const ADMIN = { cid: '3000001', name: 'Pat Admin' };

let db: Database;
let trk: ReturnType<typeof fakeBoard>;
let larry: ReturnType<typeof fakeLarry>;
let env: Record<string, unknown>;
/** Identity's answer for each teacher: a test may add to it. */
let users: Record<string, Reply>;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
	vi.spyOn(console, 'info').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	db = testDb();
	const seeded = await seedStudent(db, {
		request: { availability: 'Weekends', notificationPreference: 'discord' }
	});
	const cover = await seedStudent(db, {
		member: null,
		request: null,
		teacher: { cid: COVER.cid, initials: COVER.initials },
		teacherMember: { firstName: 'Kim', lastName: 'Cover' }
	});
	users = { ...seeded.users, ...cover.users };
	trk = fakeBoard({
		'TRK-1': { status: 'In Training', fields: { [JIRA_FIELDS.availability]: 'Weekends' } }
	});
	larry = fakeLarry();
	env = { ...JIRA_ENV, ...IDENTITY_ENV, ...CMS_ENV, LARRY: larry.binding };
	vi.stubGlobal(
		'fetch',
		identityBeside(routeFetch(trk, fakeVatusaRecords({}), fakeCms()), { users }).fetch
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

const row = async () =>
	(await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1')))[0];

const ADMIN_ROLES = ['training:admin'];

/** A POST to `?/editAvailabilityAndContact` by `cid`, who holds `roles`. */
function edit(
	fields: Record<string, string>,
	who: { cid: string; name?: string } = ADMIN,
	roles: string[] = ADMIN_ROLES
): Promise<any> {
	const body = new FormData();
	for (const [name, value] of Object.entries({ id: 'req-1', ...fields })) body.set(name, value);
	return actions.editAvailabilityAndContact!({
		locals: { db, session: testSession(who, roles) },
		platform: { env },
		params: { cid: STUDENT.cid, key: 'TRK-1' },
		request: new Request('https://training.test/x?/editAvailabilityAndContact', {
			method: 'POST',
			body
		})
	} as unknown as Parameters<
		NonNullable<typeof actions.editAvailabilityAndContact>
	>[0]) as Promise<any>;
}

async function page(cid: string, roles: string[]) {
	return (await load({
		locals: { db, session: testSession({ cid }, roles) },
		params: { cid: STUDENT.cid, key: 'TRK-1' },
		platform: { env }
	} as unknown as Parameters<typeof load>[0])) as any;
}

const NEW = { availability: 'Weeknights after 7pm', notificationPreference: 'email' };

describe('?/editAvailabilityAndContact: who may', () => {
	it('lets a training admin save both, telling the assigned teacher', async () => {
		const result = await edit(NEW);

		expect(result).toEqual({ sheetDone: 'Saved Jo Rivera’s availability and contact.' });
		expect(await row()).toMatchObject({
			availability: 'Weeknights after 7pm',
			notificationPreference: 'email'
		});
		expect(trk.writes('TRK-1')).toHaveLength(1);
		expect(trk.writes('TRK-1')[0]).toHaveProperty(JIRA_FIELDS.notificationPreference, {
			id: JIRA_NOTIFICATION_OPTIONS.email
		});
		expect(trk.comments('TRK-1')).toEqual([
			'Availability and contact edited by Pat Admin. (through training.flyindycenter.com)'
		]);
		expect(larry.direct).toHaveLength(1);
		expect(JSON.stringify(larry.direct[0])).toContain('Pat Admin');
	});

	it('lets the assigned teacher save, telling nobody', async () => {
		const result = await edit(NEW, { cid: TEACHER.cid, name: 'Sam Teacher' }, []);

		expect(result).toEqual({ sheetDone: 'Saved Jo Rivera’s availability and contact.' });
		expect((await row()).notificationPreference).toBe('email');
		expect(larry.direct).toHaveLength(0);
		expect(trk.comments('TRK-1')).toHaveLength(1);
	});

	it('refuses another teacher with a 404, writing nothing', async () => {
		const result = await edit(NEW, { cid: COVER.cid }, []);

		expect(result).toMatchObject({ status: 404 });
		expect((await row()).availability).toBe('Weekends');
		expect(trk.calls).toHaveLength(0);
	});

	describe('a pair two active teachers hold', () => {
		/** On the teacher roster long before the seeded teacher, and holding their pair too. */
		const OLDER = '1000009';

		beforeEach(async () => {
			const older = await seedStudent(db, {
				member: null,
				request: null,
				teacher: {
					cid: OLDER,
					initials: TEACHER.initials,
					joinedAt: new Date('2020-01-01T00:00:00Z')
				},
				teacherMember: { firstName: 'Lee', lastName: 'Older' }
			});
			Object.assign(users, older.users);
		});

		it('refuses the older teacher, and lets the one whose CID the request holds save', async () => {
			await setRequest({ teacherCid: TEACHER.cid });

			expect(await edit(NEW, { cid: OLDER }, [])).toMatchObject({ status: 404 });
			expect((await row()).availability).toBe('Weekends');
			expect(trk.calls).toHaveLength(0);
			expect((await page(OLDER, [])).mayEditAvailability).toBe(false);
			expect((await page(TEACHER.cid, [])).mayEditAvailability).toBe(true);

			expect(await edit(NEW, { cid: TEACHER.cid, name: 'Sam Teacher' }, [])).toEqual({
				sheetDone: 'Saved Jo Rivera’s availability and contact.'
			});
			expect((await row()).availability).toBe('Weeknights after 7pm');
		});

		it('goes by initials where the request holds no CID: the older teacher’s, as before', async () => {
			expect(await edit(NEW, { cid: TEACHER.cid }, [])).toMatchObject({ status: 404 });
			expect(await edit(NEW, { cid: OLDER, name: 'Lee Older' }, [])).toEqual({
				sheetDone: 'Saved Jo Rivera’s availability and contact.'
			});
		});
	});

	it('refuses staff who only manage students, and anyone with no part in teaching', async () => {
		expect(await edit(NEW, { cid: '3000002' }, ['training:students:manage'])).toMatchObject({
			status: 404
		});
		expect(await edit(NEW, { cid: STUDENT.cid }, [])).toMatchObject({ status: 404 });
		expect(trk.calls).toHaveLength(0);
	});
});

describe('?/editAvailabilityAndContact: what is saved', () => {
	it('changes contact alone, telling the teacher', async () => {
		await edit({ availability: 'Weekends', notificationPreference: 'email' });

		expect(await row()).toMatchObject({
			availability: 'Weekends',
			notificationPreference: 'email'
		});
		expect(larry.direct).toHaveLength(1);
		expect(JSON.stringify(larry.direct[0])).toContain('now prefers to be contacted by Email.');
	});

	it('changes availability alone', async () => {
		await edit({ availability: 'Weeknights', notificationPreference: 'discord' });

		expect(await row()).toMatchObject({
			availability: 'Weeknights',
			notificationPreference: 'discord'
		});
		expect(Object.keys(trk.writes('TRK-1')[0])).toEqual([JIRA_FIELDS.availability]);
	});

	it('refuses empty availability, as the student’s own save does', async () => {
		expect(await edit({ availability: '  ', notificationPreference: 'email' })).toMatchObject({
			status: 400,
			data: { availabilityError: 'Tell us roughly when you are available to train.' }
		});
	});

	it('changes nothing and keeps the refusal when Jira is down', async () => {
		trk.fail(() => true, 'down');

		const result = await edit(NEW);

		expect(result).toMatchObject({ status: 502, data: { availabilityError: expect.any(String) } });
		expect(await row()).toMatchObject({
			availability: 'Weekends',
			notificationPreference: 'discord'
		});
		expect(larry.direct).toHaveLength(0);
	});

	for (const status of ['waitlist', 'in-training', 'needs-catp'] as const) {
		it(`saves at ${status}`, async () => {
			await setRequest({ status });
			trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
			vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users: {} }).fetch);

			expect(await edit(NEW)).toMatchObject({ sheetDone: expect.any(String) });
		});
	}

	for (const status of ['rating-exam', 'certification-update', 'completed'] as const) {
		it(`refuses at ${status} with a 404`, async () => {
			await setRequest({ status });

			expect(await edit(NEW)).toMatchObject({ status: 404 });
			expect((await row()).availability).toBe('Weekends');
		});
	}
});

describe('the page offers it', () => {
	it('to a training admin and to the assigned teacher, at the open statuses', async () => {
		expect((await page('3000001', ADMIN_ROLES)).mayEditAvailability).toBe(true);
		expect((await page(TEACHER.cid, [])).mayEditAvailability).toBe(true);
	});

	it('not to another teacher', async () => {
		await setRequest({ teacher: COVER.initials });
		expect((await page(COVER.cid, [])).mayEditAvailability).toBe(true);
		expect((await page(TEACHER.cid, [])).mayEditAvailability).toBe(false);
	});

	it('to staff who manage students and are the assigned teacher, whose save it accepts', async () => {
		const page_ = await page(TEACHER.cid, ['training:students:manage']);
		expect(page_.viewer).toBe('staff');
		expect(page_.mayEditAvailability).toBe(true);
		expect(
			await edit(NEW, { cid: TEACHER.cid, name: 'Sam Teacher' }, ['training:students:manage'])
		).toEqual({ sheetDone: 'Saved Jo Rivera’s availability and contact.' });
	});

	it('not to staff who manage students and teach, but not this request', async () => {
		expect((await page(COVER.cid, ['training:students:manage'])).mayEditAvailability).toBe(false);
	});

	it('not to staff without admin, and not once training is past', async () => {
		expect((await page('3000002', ['training:students:manage'])).mayEditAvailability).toBe(false);
		await setRequest({ status: 'rating-exam' });
		expect((await page('3000001', ADMIN_ROLES)).mayEditAvailability).toBe(false);
	});
});
