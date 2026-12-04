import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { CMS_ENV, fakeCms, fakeEdition, fakeGradePoint, fakeScale } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { seedStudent } from '$lib/testing/seed';
import { rowActions } from './row-actions';
import { actions, load } from './+page.server';

/**
 * Place at a lesson plan from a row of `/waitlist`: offered where the request
 * page offers it (the same `staffPlacing()` read) and refused as the request
 * page refuses it (the same `place` action). The request (`req-1`) is S-GC's,
 * in training on the CMS fake's X-GC edition 1; S-GC's current edition has
 * S-GC-1, S-GC-2 and an exam. Every person is made up.
 */

const ENV = { ...IDENTITY_ENV, ...CMS_ENV, ...JIRA_ENV } as unknown as Partial<Env>;
const ADMIN = { cid: '3000001', name: 'Pat Admin' };
const NOW = new Date('2026-12-01T15:00:00Z');
const WHY = 'Came to us rated S1 from another facility.';
const STALE = 'This request was changed since you opened it. Reload to see it.';

let db: Database;
let users: Record<string, Reply>;
let trk: ReturnType<typeof fakeBoard>;

function useCms(editions = [fakeEdition(), fakeEdition({ course: { code: 'S-GC' } })]) {
	vi.stubGlobal('fetch', identityBeside(routeFetch(fakeCms({ editions }), trk), { users }).fetch);
}

beforeEach(async () => {
	db = testDb();
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	users = seeded.users;
	trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	useCms();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

const onFile = async () =>
	(await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1')))[0];

/** `/waitlist`'s row for the request, as someone holding `roles` loads the page. */
async function rowAs(roles: string[] = ['training:students:manage']) {
	const data = (await load({
		locals: { db, session: testSession(ADMIN, roles) },
		platform: { env: ENV }
	} as unknown as Parameters<typeof load>[0])) as any;
	return data.sheet?.rows.find((row: { id: string }) => row.id === 'req-1');
}

/** A POST to `/waitlist?/place`. */
function place(fields: Record<string, string>, roles = ['training:students:manage']): Promise<any> {
	const body = new FormData();
	for (const [name, value] of Object.entries({ id: 'req-1', revision: '0', ...fields })) {
		body.set(name, value);
	}
	return actions.place!({
		locals: { db, session: testSession(ADMIN, roles) },
		platform: { env: ENV },
		request: new Request('https://training.test/waitlist?/place', { method: 'POST', body })
	} as unknown as Parameters<NonNullable<typeof actions.place>>[0]) as Promise<any>;
}

const X_GC = [
	{ id: 'plan-x-gc-1', code: 'X-GC-1', title: 'Made-up lesson X-GC-1' },
	{ id: 'plan-x-gc-2', code: 'X-GC-2', title: 'Made-up lesson X-GC-2' }
];

describe('/waitlist: Place offered on a row', () => {
	it('lists Place in the row’s menu, with the kept edition’s plans but the exam and the revision', async () => {
		await setRequest({ revision: 3 });
		const row = await rowAs();
		expect(row.place).toEqual({ choices: X_GC, revision: 3, placedCode: null });
		expect(rowActions(row).menu).toContain('place');
	});

	it('begins Start at on the latest placing’s plan', async () => {
		await place({ plan: 'plan-x-gc-2', why: WHY });
		expect((await rowAs()).place).toMatchObject({ revision: 1, placedCode: 'X-GC-2' });
	});

	it('offers it on the waitlist, on the course’s current edition, as the request page does', async () => {
		await setRequest({ status: 'waitlist', teacher: null, editionId: null, editionNumber: null });
		const row = await rowAs();
		expect(row.place.choices.map((plan: { code: string }) => plan.code)).toEqual([
			'S-GC-1',
			'S-GC-2'
		]);
		expect(rowActions(row).menu).toContain('place');
	});

	it('offers none without a published edition with every grade point numbered', async () => {
		await setRequest({ editionId: null, editionNumber: null });
		useCms([fakeEdition()]);
		let row = await rowAs();
		expect(row.place).toBeNull();
		expect(rowActions(row).menu).not.toContain('place');

		const scale = fakeScale({
			points: [fakeGradePoint(1), fakeGradePoint(2, { number: null }), fakeGradePoint(3)]
		});
		useCms([fakeEdition({ course: { code: 'S-GC' }, scale })]);
		row = await rowAs();
		expect(row.place).toBeNull();
		expect(rowActions(row).menu).not.toContain('place');
	});

	it('offers none at Rating Exam, after Needs CATP, or at Audit', async () => {
		for (const values of [
			{ status: 'rating-exam' as const },
			{ status: 'in-training' as const, gradesheetsEndedOn: '2026-11-20' },
			{ status: 'certification-update' as const, gradesheetsEndedOn: null }
		]) {
			await setRequest(values);
			const row = await rowAs();
			// At Audit the sheet may not list the request at all.
			expect(row?.place ?? null).toBeNull();
			if (row) expect(rowActions(row).menu).not.toContain('place');
		}
	});

	it('loads no sheet, so no Place, for someone without training:students:manage', async () => {
		expect(await rowAs(['training:teachers:manage'])).toBeUndefined();
	});
});

describe('/waitlist ?/place: refused as on the request page', () => {
	it('places them, as the request page does', async () => {
		const result = await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(result).toEqual({
			sheetDone:
				'Jo Rivera is placed at X-GC-2 Made-up lesson X-GC-2. The lesson plans before it are credited.'
		});
		expect((await onFile()).placedPlanId).toBe('plan-x-gc-2');
	});

	it('refuses a stale revision, no reason, and the exam', async () => {
		await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(await place({ plan: 'plan-x-gc-1', why: WHY })).toEqual({
			status: 409,
			data: { sheetError: STALE }
		});
		expect(await place({ plan: 'plan-x-gc-1', why: '  ', revision: '1' })).toEqual({
			status: 400,
			data: { sheetError: 'Say why.' }
		});
		expect(await place({ plan: 'plan-x-gc-ex', why: WHY, revision: '1' })).toEqual({
			status: 400,
			data: { sheetError: 'Choose a lesson plan that is not the exam.' }
		});
	});

	it('refuses where the stage does not allow it', async () => {
		await setRequest({ status: 'rating-exam' });
		expect(await place({ plan: 'plan-x-gc-2', why: WHY })).toMatchObject({ status: 409 });
		expect((await onFile()).placedPlanId).toBeNull();
	});

	it('turns away someone without training:students:manage', async () => {
		await expect(
			place({ plan: 'plan-x-gc-2', why: WHY }, ['training:teachers:manage'])
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect((await onFile()).placedPlanId).toBeNull();
	});
});
