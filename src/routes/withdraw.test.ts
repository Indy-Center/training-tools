import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { testSession } from '$lib/testing/identity';
import { seedStudent, STUDENT } from '$lib/testing/seed';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { actions } from './+page.server';

type WithdrawEvent = Parameters<typeof actions.withdraw>[0];

let db: Database;

beforeEach(() => {
	db = testDb();
});

function withdraw(id: string, cid: string = STUDENT.cid) {
	const body = new FormData();
	body.set('id', id);
	return actions.withdraw({
		locals: { db, session: testSession({ cid }) },
		request: new Request('https://training.test/?/withdraw', { method: 'POST', body }),
		platform: undefined
	} as unknown as WithdrawEvent);
}

async function seed(request: Partial<InsertEnrollment>) {
	await seedStudent(db, { request });
}

const statusOf = async (id = 'req-1') =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, id) }))?.status;

describe('/ ?/withdraw', () => {
	for (const status of ['waitlist', 'in-training', 'rating-exam', 'needs-catp'] as const) {
		it(`withdraws an open request at ${status}`, async () => {
			await seed({ status });

			await expect(withdraw('req-1')).rejects.toMatchObject({ status: 303, location: '/' });

			expect(await statusOf()).toBe('withdrawn');
		});
	}

	it('refuses while the request is paused by a roster removal, and leaves it as it was', async () => {
		await seed({
			status: 'removed',
			rosterRemovedAt: new Date('2026-10-21T16:00:00Z'),
			rosterRemovedFrom: 'in-training',
			restoreBy: new Date('2026-11-19T15:00:00Z')
		});

		expect(await withdraw('req-1')).toMatchObject({
			status: 409,
			data: { formError: 'Your request is paused.' }
		});
		expect(await statusOf()).toBe('removed');
	});

	for (const [what, request] of [
		['completed', { status: 'completed' }],
		['removed for good', { status: 'removed' }],
		[
			'whose restore window closed',
			{
				status: 'removed',
				rosterRemovedAt: new Date('2026-10-21T16:00:00Z'),
				restoreClosedAt: new Date('2026-11-19T15:00:00Z'),
				restoreClosedReason: 'expired'
			}
		],
		['already withdrawn', { status: 'withdrawn', withdrawnAt: new Date('2026-11-01T00:00:00Z') }]
	] as const) {
		it(`refuses a request that is ${what} as gone, and leaves it as it was`, async () => {
			await seed(request);

			expect(await withdraw('req-1')).toMatchObject({
				status: 404,
				data: { formError: 'That request is no longer open.' }
			});
			expect(await statusOf()).toBe(request.status);
		});
	}

	it('refuses a request at Audit as finished, and leaves it as it was', async () => {
		await seed({ status: 'certification-update' });

		expect(await withdraw('req-1')).toMatchObject({
			status: 409,
			data: { formError: 'Your training is finished, so there is nothing to withdraw.' }
		});
		expect(await statusOf()).toBe('certification-update');
	});

	it('withdraws the newer request beside one at Audit, and leaves the audited one closed', async () => {
		await seed({ status: 'certification-update', createdAt: new Date('2026-01-01T00:00:00Z') });
		await db.insert(enrollmentsTable).values({
			id: 'req-2',
			cid: STUDENT.cid,
			course: 'A-LC',
			status: 'waitlist',
			submittedName: 'Jo Rivera',
			createdAt: new Date('2026-06-01T00:00:00Z')
		});

		await expect(withdraw('req-2')).rejects.toMatchObject({ status: 303, location: '/' });

		expect(await statusOf('req-2')).toBe('withdrawn');
		expect(await statusOf('req-1')).toBe('certification-update');
	});

	it("refuses a hand-made POST for someone else's request as gone", async () => {
		await seed({ status: 'waitlist' });

		expect(await withdraw('req-1', '1000999')).toMatchObject({
			status: 404,
			data: { formError: 'That request is no longer open.' }
		});
		expect(await statusOf()).toBe('waitlist');
	});

	it('refuses a POST that names no request', async () => {
		await seed({ status: 'waitlist' });

		expect(await withdraw('')).toMatchObject({
			status: 400,
			data: { formError: 'Could not work out which request to withdraw.' }
		});
	});
});
