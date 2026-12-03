import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { certificationsTable } from '$lib/db/schema/certifications';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import { cookieJar, testSession } from '$lib/testing/identity';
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
