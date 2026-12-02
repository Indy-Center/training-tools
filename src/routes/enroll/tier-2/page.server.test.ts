import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { testSession } from '$lib/testing/identity';
import { certificationsTable } from '$lib/db/schema/certifications';
import { rosterMembersTable } from '$lib/db/schema/roster';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { MOODLE_COURSE_URLS } from '$lib/config';
import { load } from './+page.server';

const CID = '1000002';

let db: Database;

beforeEach(() => {
	db = testDb();
});

async function rostered() {
	await db.insert(rosterMembersTable).values({
		cid: CID,
		firstName: 'Sam',
		lastName: 'Okoye',
		rating: 5,
		ratingShort: 'C1',
		membership: 'visit',
		facility: 'ZZZ',
		data: {} as VatusaRosterMember
	});
}

async function hold(code: 'E-RC' | 'T2-CTR', kind: 'certification' | 'endorsement') {
	await db.insert(certificationsTable).values({
		id: `held-${code}`,
		cid: CID,
		code,
		kind,
		grantBasis: 'manual'
	});
}

const visit = () =>
	load({
		locals: {
			db,
			session: testSession({ cid: CID, name: 'Sam Okoye', rating: 'C1', division: 'USA' })
		} as unknown as App.Locals
	} as unknown as Parameters<typeof load>[0]);

describe('/enroll/tier-2 load', () => {
	it('gives the rating and the course link to a rostered member due Tier 2', async () => {
		await rostered();
		await hold('E-RC', 'certification');
		expect(await visit()).toEqual({
			ratingShort: 'C1',
			courseUrl: MOODLE_COURSE_URLS['T2-CTR']
		});
	});

	it('sends a member who already holds T2-CTR home', async () => {
		await rostered();
		await hold('E-RC', 'certification');
		await hold('T2-CTR', 'endorsement');
		await expect(visit()).rejects.toMatchObject({ status: 303, location: '/' });
	});

	it('sends a member without E-RC home', async () => {
		await rostered();
		await expect(visit()).rejects.toMatchObject({ status: 303, location: '/' });
	});

	it('sends a member off the roster home', async () => {
		await expect(visit()).rejects.toMatchObject({ status: 303, location: '/' });
	});
});
