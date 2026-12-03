import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { certificationsTable } from '$lib/db/schema/certifications';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import { cookieJar, testSession } from '$lib/testing/identity';
import { seedGradesheet } from '$lib/testing/seed';
import { load } from './+layout.server';

type LoadEvent = Parameters<typeof load>[0];

function visit(cookies: Record<string, string> = {}) {
	return load({
		locals: { db: testDb(), session: null },
		cookies: cookieJar(cookies).cookies
	} as unknown as LoadEvent);
}

describe('the root layout load, on the time zone', () => {
	it('hands on the zone the shared cookie holds', async () => {
		const data = await visit({ 'indy-time-zone': 'America/Chicago' });

		expect(data?.timeZone).toEqual({ kind: 'zone', zone: 'America/Chicago' });
	});

	it('hands on Zulu when the cookie chose it', async () => {
		const data = await visit({ 'indy-time-zone': 'zulu' });

		expect(data?.timeZone).toEqual({ kind: 'zulu' });
	});

	it('hands on none when nothing is saved', async () => {
		const data = await visit();

		expect(data?.timeZone).toBeUndefined();
	});
});

describe('the root layout load, on whether there are records to link to', () => {
	const CID = '1000301';

	function visitAs(db: Database) {
		return load({
			locals: { db, session: testSession({ cid: CID }) },
			cookies: cookieJar().cookies
		} as unknown as LoadEvent);
	}

	it('is false for a member with no gradesheet and no open request', async () => {
		expect((await visitAs(testDb()))?.hasRecords).toBe(false);
	});

	it('is false signed out', async () => {
		expect((await visit())?.hasRecords).toBe(false);
	});

	it('is true with an open request', async () => {
		const db = testDb();
		await db.insert(enrollmentsTable).values({
			id: 'req-open',
			cid: CID,
			course: 'S-LC',
			status: 'waitlist',
			submittedName: 'Ash Example'
		});
		expect((await visitAs(db))?.hasRecords).toBe(true);
	});

	it('is true with a gradesheet and the request closed', async () => {
		const db = testDb();
		await db.insert(enrollmentsTable).values({
			id: 'req-done',
			cid: CID,
			course: 'S-LC',
			status: 'completed',
			submittedName: 'Ash Example'
		});
		await seedGradesheet(db, { id: 'sheet-a', enrollmentId: 'req-done', cid: CID });
		expect((await visitAs(db))?.hasRecords).toBe(true);
	});
});

describe('the root layout load, for a teacher whose own request is at Audit', () => {
	/** A made-up teacher, holding T-RC and Tier 2, at Audit on E-RC. */
	const CID = '1000300';
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db.insert(teachersTable).values({ cid: CID, roles: ['MTR'] });
		await db.insert(certificationsTable).values([
			{ id: 'cert-1', cid: CID, code: 'T-RC', kind: 'certification', grantBasis: 'manual' },
			{ id: 'cert-2', cid: CID, code: 'T2-CTR', kind: 'endorsement', grantBasis: 'manual' }
		]);
		await db.insert(enrollmentsTable).values({
			id: 'req-audit',
			cid: CID,
			course: 'E-RC',
			status: 'certification-update',
			submittedName: 'Ash Example',
			createdAt: new Date('2026-03-01T12:00:00Z')
		});
	});

	function visitAs() {
		return load({
			locals: { db, session: testSession({ cid: CID }) },
			cookies: cookieJar().cookies
		} as unknown as LoadEvent);
	}

	it('counts the audited course as held, so the site opens on /teach', async () => {
		expect((await visitAs())?.landsOnTeach).toBe(true);
	});

	it('does not while a newer request is open', async () => {
		await db.insert(enrollmentsTable).values({
			id: 'req-next',
			cid: CID,
			course: 'S-LC',
			status: 'waitlist',
			submittedName: 'Ash Example',
			createdAt: new Date('2026-06-01T12:00:00Z')
		});

		expect((await visitAs())?.landsOnTeach).toBe(false);
	});
});
