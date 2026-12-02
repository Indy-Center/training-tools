import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials
} from '$lib/testing/identity';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { Role } from '$lib/utils/permissions';
import { load } from './+page.server';

/**
 * The Training records panel on `/teachers/{cid}`: the teacher's own filings,
 * naming each student. In-memory D1; identity and VATUSA faked at `fetch`.
 * Made-up people.
 */

const TEACHER = '1500701';
const OTHER = '1500702';
const ADMIN = '3500703';
const STUDENT = '1500711';
const ENV = { ...IDENTITY_ENV, VATUSA_API_KEY: 'made-up-key' };

let db: Database;

const member = (cid: string, firstName: string, lastName: string) => ({
	cid,
	firstName,
	lastName,
	rating: 5,
	ratingShort: 'C1',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { roles: [] } as never
});

function vatusa(records: Parameters<typeof fakeVatusaRecords>[0]) {
	const ctrs = fakeVatusaRecords(records);
	const beside = identityBeside(ctrs.fetch, {
		users: usersWithInitials({ [TEACHER]: 'WQ', [OTHER]: 'ZD' })
	});
	vi.stubGlobal('fetch', beside.fetch);
	return ctrs;
}

const seeded = {
	[STUDENT]: [{ id: 1, instructor_id: Number(TEACHER) }],
	'1500799': [
		{ id: 2, instructor_id: Number(TEACHER), session_date: '2026-10-02 18:00:00' },
		{ id: 3, instructor_id: Number(OTHER) }
	]
};

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	await db.delete(teachersTable);
	await db.insert(teachersTable).values([
		{ cid: TEACHER, roles: ['MTR'], joinedAt: new Date('2026-02-01T00:00:00Z') },
		{ cid: OTHER, roles: ['INS'], joinedAt: new Date('2026-03-01T00:00:00Z') }
	]);
	await db
		.insert(rosterMembersTable)
		.values([
			member(TEACHER, 'Wren', 'Quill'),
			member(OTHER, 'Zed', 'Dorn'),
			member(STUDENT, 'Ola', 'Fern')
		]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

type LoadEvent = Parameters<typeof load>[0];

async function open(cid: string, session: ReturnType<typeof testSession>, env = ENV) {
	return (await load({
		locals: { db, session },
		params: { cid },
		platform: { env }
	} as unknown as LoadEvent)) as { records: { id: number; student: { name: string } }[] | null };
}

describe('/teachers/{cid}: Training records', () => {
	it("shows the teacher's records to a training admin, newest first, naming the students", async () => {
		vatusa(seeded);

		const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

		expect(data.records?.map((r) => [r.id, r.student.name])).toEqual([
			[2, 'CID 1500799'],
			[1, 'Ola Fern']
		]);
	});

	it('shows them to the teacher on their own page', async () => {
		vatusa(seeded);

		const data = await open(TEACHER, testSession({ cid: TEACHER, name: 'Wren Quill' }));

		expect(data.records?.map((r) => r.id)).toEqual([2, 1]);
	});

	it('redirects another teacher, reading nothing from VATUSA', async () => {
		const ctrs = vatusa(seeded);

		await expect(
			open(TEACHER, testSession({ cid: OTHER, name: 'Zed Dorn' }))
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect(ctrs.calls).toEqual([]);
	});

	it('is null when VATUSA is down, and the rest of the page loads', async () => {
		vatusa(seeded).answer('facility', 'down');

		const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

		expect(data.records).toBeNull();
		expect(data).toMatchObject({ teacher: { cid: TEACHER } });
	});

	it('is null with no key', async () => {
		vatusa(seeded);

		const data = await open(
			TEACHER,
			testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]),
			IDENTITY_ENV as typeof ENV
		);

		expect(data.records).toBeNull();
	});

	it('is an empty list when the teacher has filed none', async () => {
		vatusa({ [STUDENT]: [{ id: 3, instructor_id: Number(OTHER) }] });

		const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

		expect(data.records).toEqual([]);
	});
});
