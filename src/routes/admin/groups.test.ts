import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '$lib/utils/permissions';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, fakeIdentity, testSession, usersWithInitials } from '$lib/testing/identity';
import type { Database } from '$lib/server/db';
import { certificationsTable } from '$lib/db/schema/certifications';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { PanelGroup } from '$lib/groups';
import { load } from './+page.server';

// Made-up people; nothing here is a real controller.
const person = (cid: string, first: string, last: string) => ({
	cid,
	firstName: first,
	lastName: last,
	rating: 4,
	ratingShort: 'S3',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { flag_nameprivacy: false, roles: [] } as never
});

const admin = {
	session: testSession({ cid: '9990001' }, [Role.ADMIN])
};

describe('/admin groups', () => {
	let db: Database;

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	beforeEach(async () => {
		// 1000101 has never signed in to an identity app; 1000103 holds JR too.
		vi.stubGlobal(
			'fetch',
			fakeIdentity({
				users: usersWithInitials({ '1000100': 'JR', '1000102': 'NN', '1000103': 'JR' })
			}).fetch
		);
		db = testDb();
		// Migration 0010 seeds the real teacher roster; start from ours instead.
		await db.delete(teachersTable);
		await db
			.insert(rosterMembersTable)
			.values([
				person('1000100', 'Joanna', 'Rivera'),
				person('1000101', 'Sam', 'Wu'),
				person('1000201', 'Ann', 'Lee'),
				{ ...person('1000102', '', ''), firstName: '', lastName: '' }
			]);
		await db.insert(certificationsTable).values({
			id: 'c1',
			cid: '1000201',
			code: 'A-GC',
			kind: 'certification',
			grantBasis: 'manual'
		});
		await db.insert(teachersTable).values([
			{ cid: '1000100', roles: ['MTR'], joinedAt: new Date('2026-01-01T00:00:00Z') },
			{ cid: '1000101', roles: ['MTR'] },
			{ cid: '1000102', roles: ['MTR'] },
			{ cid: '1000103', roles: ['MTR'], joinedAt: new Date('2026-06-01T00:00:00Z') }
		]);
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000201',
			course: 'A-LC',
			status: 'in-training',
			submittedName: 'Ann Lee',
			teacher: 'JR'
		});
	});

	async function groups() {
		const event = {
			locals: { ...admin, db },
			platform: { env: IDENTITY_ENV }
		} as unknown as Parameters<typeof load>[0];
		const data = (await load(event)) as { groups: PanelGroup[] };
		return data.groups;
	}

	it('lists each group with its members by name, and how many', async () => {
		const panel = await groups();

		expect(panel.find((group) => group.key === 'credential:A-GC')).toEqual({
			key: 'credential:A-GC',
			name: 'A-GC',
			room: null,
			members: ['Ann Lee'],
			held: null
		});
		// Top down: holding A-GC puts her in S-GC too.
		expect(panel.find((group) => group.key === 'credential:S-GC')?.members).toEqual(['Ann Lee']);
		expect(panel.find((group) => group.key === 'teacher:1000100')).toEqual({
			key: 'teacher:1000100',
			name: 'JR',
			room: 'Joanna Rivera',
			members: ['Joanna Rivera', 'Ann Lee'],
			held: null
		});
	});

	it('shows held groups with why', async () => {
		const panel = await groups();

		expect(panel.find((group) => group.key === 'teacher:1000101')?.held).toBe('no-initials');
		expect(panel.find((group) => group.key === 'teacher:1000102')?.held).toBe('no-name');
		// The newer holder of JR: the older teacher keeps the pair and isn't held.
		expect(panel.find((group) => group.key === 'teacher:1000103')?.held).toBe('shared-initials');
		expect(panel.find((group) => group.key === 'teacher:1000100')?.held).toBeNull();
	});
});
