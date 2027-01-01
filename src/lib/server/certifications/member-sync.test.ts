import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { fakeLarry } from '$lib/testing/larry';
import {
	getHeldCredentials,
	grantArrivalCertifications,
	setCertification,
	toggleEndorsement
} from './index';

// Made-up people; nothing here is a real controller.
const CID = '1000201';
const STAFF = '1000900';

/**
 * larry and the env holding it; `calls` is the CIDs of every `syncMembers()`
 * call, refused or not, since the last `forget()`.
 */
function larryEnv(fail = false) {
	const larry = fakeLarry();
	if (fail) larry.refuse('syncMembers', () => true, 'larry is down');
	return {
		env: { LARRY: larry.binding } as Partial<Env>,
		get calls() {
			return larry.calls
				.filter((call) => call.method === 'syncMembers')
				.map((call) => call.request as number[]);
		},
		forget: () => void (larry.calls.length = 0)
	};
}

const codes = async (db: Database) => (await getHeldCredentials(db, CID)).map((row) => row.code);

describe('a credential change tells larry', () => {
	let db: Database;

	beforeEach(() => {
		db = testDb();
	});

	it('once for a change of certification, after every write', async () => {
		const larry = larryEnv();
		await setCertification(db, larry.env, CID, 'S-GC', STAFF);
		await toggleEndorsement(db, larry.env, CID, 'S-LC', STAFF);
		larry.forget();

		// Revokes S-GC and S-LC, grants A-GC: three writes, one call.
		await setCertification(db, larry.env, CID, 'A-GC', STAFF);

		expect(larry.calls).toEqual([[Number(CID)]]);
	});

	it('for an endorsement granted or removed', async () => {
		const larry = larryEnv();
		await setCertification(db, larry.env, CID, 'S-GC', STAFF);
		larry.forget();

		await toggleEndorsement(db, larry.env, CID, 'S-LC', STAFF);
		await toggleEndorsement(db, larry.env, CID, 'S-LC', STAFF);

		expect(larry.calls).toEqual([[Number(CID)], [Number(CID)]]);
	});

	it('not when nothing changed', async () => {
		const larry = larryEnv();
		await setCertification(db, larry.env, CID, 'S-GC', STAFF);
		larry.forget();

		await setCertification(db, larry.env, CID, 'S-GC', STAFF);
		// T2-CTR needs E-RC, so it is refused.
		await toggleEndorsement(db, larry.env, CID, 'T2-CTR', STAFF);

		expect(larry.calls).toEqual([]);
	});

	it('and a failed call does not fail the write', async () => {
		const larry = larryEnv(true);

		await setCertification(db, larry.env, CID, 'S-GC', STAFF);

		expect(larry.calls).toHaveLength(1);
		expect(await codes(db)).toEqual(['S-GC']);
	});

	describe('for arrivals', () => {
		it('in one call for everyone granted this run', async () => {
			await db.insert(rosterMembersTable).values(
				['1000301', '1000302'].map((cid) => ({
					cid,
					firstName: 'New',
					lastName: 'Arrival',
					rating: 3,
					ratingShort: 'S2',
					membership: 'home' as const,
					facility: FACILITY_ID,
					data: { flag_nameprivacy: false, roles: [] } as never
				}))
			);
			// Both controlled last week, so both are granted their rating's certification.
			const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => Response.json({ items: [{ connection_id: { end: lastWeek } }] }))
			);
			const larry = larryEnv();

			const result = await grantArrivalCertifications(db, larry.env);

			expect(result.granted).toBe(2);
			expect(larry.calls).toEqual([[1000301, 1000302]]);
		});
	});
});
