import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { testDb } from '$lib/server/test-db';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { seedStudent, STUDENT } from '$lib/testing/seed';
import { actions as homeActions } from './+page.server';
import { actions as waitlistActions } from './waitlist/+page.server';

let db: Database;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	const { users } = await seedStudent(db, { request: { availability: 'Weekends' } });
	const trk = fakeBoard({
		'TRK-1': { status: 'In Training', fields: { [JIRA_FIELDS.availability]: 'Weekends' } }
	});
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const saved = async () =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'req-1') }))
		?.availability;

const env = () =>
	({ ...JIRA_ENV, ...IDENTITY_ENV, LARRY: fakeLarry().binding }) as unknown as Partial<Env>;

function form(fields: Record<string, string>) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	return new Request('https://training.test/?/editAvailability', { method: 'POST', body });
}

describe('/ ?/editAvailability', () => {
	const post = (fields: Record<string, string>, cid: string = STUDENT.cid) =>
		homeActions.editAvailability({
			locals: { db, session: testSession({ cid }) },
			request: form(fields),
			platform: { env: env() }
		} as unknown as Parameters<typeof homeActions.editAvailability>[0]) as Promise<any>;

	it('saves a student’s own and says who was told', async () => {
		expect(await post({ id: 'req-1', availability: 'Weeknights' })).toEqual({
			availabilitySaved: 'Saved. Sam Teacher has been told.'
		});
		expect(await saved()).toBe('Weeknights');
	});

	it('refuses someone else’s request, leaving it as it was', async () => {
		const result = await post({ id: 'req-1', availability: 'Weeknights' }, '1000999');

		expect(result.status).toBe(404);
		expect(result.data).toEqual({
			availabilityError: 'That request is no longer open. Reload the page.'
		});
		expect(await saved()).toBe('Weekends');
	});

	it('refuses an empty answer, keeping what they had', async () => {
		const result = await post({ id: 'req-1', availability: '  ' });

		expect(result.status).toBe(400);
		expect(result.data).toEqual({
			availabilityError: 'Tell us roughly when you are available to train.'
		});
		expect(await saved()).toBe('Weekends');
	});

	it('refuses once training has ended', async () => {
		await db.update(enrollmentsTable).set({ status: 'rating-exam' });

		const result = await post({ id: 'req-1', availability: 'Weeknights' });

		expect(result.status).toBe(404);
		expect(result.data.availabilityError).toBe('That request is no longer open. Reload the page.');
	});

	it('refuses a request at Audit, and saves the newer one beside it', async () => {
		await db
			.update(enrollmentsTable)
			.set({ status: 'certification-update', createdAt: new Date('2026-01-01T00:00:00Z') });
		await db.insert(enrollmentsTable).values({
			id: 'req-2',
			cid: STUDENT.cid,
			course: 'A-LC',
			status: 'waitlist',
			submittedName: 'Jo Rivera',
			availability: 'Weekends',
			createdAt: new Date('2026-06-01T00:00:00Z')
		});

		const audited = await post({ id: 'req-1', availability: 'Weeknights' });
		expect(audited.status).toBe(404);
		expect(audited.data.availabilityError).toBe('That request is no longer open. Reload the page.');
		expect(await saved()).toBe('Weekends');

		expect(await post({ id: 'req-2', availability: 'Weeknights' })).toMatchObject({
			availabilitySaved: expect.any(String)
		});
	});
});

describe('/waitlist ?/editAvailability', () => {
	const post = (fields: Record<string, string>, roles: string[] = ['training:students:manage']) =>
		waitlistActions.editAvailability!({
			locals: { db, session: testSession({ cid: '3000001', name: 'Pat Admin' }, roles) },
			request: form(fields),
			platform: { env: env() }
		} as unknown as Parameters<
			NonNullable<typeof waitlistActions.editAvailability>
		>[0]) as Promise<any>;

	it('saves a student’s for an admin, with the student named', async () => {
		expect(await post({ id: 'req-1', availability: 'Weeknights' })).toEqual({
			sheetDone: 'Jo Rivera’s availability is saved. Sam Teacher has been told.'
		});
		expect(await saved()).toBe('Weeknights');
	});

	it('is for training admins alone', async () => {
		await expect(post({ id: 'req-1', availability: 'Weeknights' }, [])).rejects.toMatchObject({
			status: 303,
			location: '/'
		});
		expect(await saved()).toBe('Weekends');
	});

	it('refuses a request that is not there or no longer open', async () => {
		const result = await post({ id: 'nope', availability: 'Weeknights' });

		expect(result.status).toBe(404);
		expect(result.data).toEqual({
			availabilityError: 'That request is no longer open. Reload the page.'
		});
	});

	it('refuses an empty answer', async () => {
		const result = await post({ id: 'req-1', availability: '' });

		expect(result.status).toBe(400);
		expect(await saved()).toBe('Weekends');
	});
});
