import { describe, expect, it } from 'vitest';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { testDb } from '$lib/server/test-db';
import { testSession } from '$lib/testing/identity';
import { load } from './+page.server';

describe('/certifications/[cid]', () => {
	it("says who the controller is, with their email and no Discord account's ID", async () => {
		const db = testDb();
		await db.insert(rosterMembersTable).values({
			cid: '1000001',
			firstName: 'Jo',
			lastName: 'Rivera',
			rating: 3,
			ratingShort: 'S2',
			membership: 'home',
			facility: 'ZID',
			email: 'jo@example.com',
			facilityJoinedAt: '2026-01-01',
			data: {} as never
		});

		const data = (await load({
			locals: { db, session: testSession({ cid: '2000001' }, ['training:admin']) },
			params: { cid: '1000001' }
		} as unknown as Parameters<typeof load>[0])) as any;

		expect(data.controller).toEqual({
			cid: '1000001',
			name: 'Jo Rivera',
			ratingShort: 'S2',
			membership: 'home',
			facilityJoinedAt: '2026-01-01',
			email: 'jo@example.com'
		});
	});
});
