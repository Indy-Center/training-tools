import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	IDENTITY_ENV,
	IDENTITY_URL,
	fakeIdentity,
	usersWithInitials,
	type Reply
} from '$lib/testing/identity';
import { InitialsUnavailable, identityReads, readTeachers, requireTeachers } from './initials';

// Made-up people; nothing here is a real controller.
const JAN = new Date('2026-01-01T00:00:00Z');
const FEB = new Date('2026-02-01T00:00:00Z');
const MAR = new Date('2026-03-01T00:00:00Z');

const env: Partial<Env> = IDENTITY_ENV;

let db: Database;

beforeEach(async () => {
	db = testDb();
	// A migration seeds the first teacher roster.
	await db.delete(teachersTable);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function identity(users: Record<string, Reply>) {
	const fake = fakeIdentity({ users });
	vi.stubGlobal('fetch', fake.fetch);
	return fake;
}

const teacher = (cid: string, joinedAt: Date, removedAt: Date | null = null) =>
	db.insert(teachersTable).values({ cid, roles: ['MTR'], joinedAt, removedAt });

const onRoster = (cid: string, first: string, facilityJoinedAt: string | null) =>
	db.insert(rosterMembersTable).values({
		cid,
		firstName: first,
		lastName: 'Example',
		rating: 4,
		ratingShort: 'S3',
		membership: 'home',
		facility: FACILITY_ID,
		facilityJoinedAt,
		data: { roles: [] } as never
	});

/** Each teacher's initials, and who keeps the pair of one who is held. */
async function read() {
	const { teachers, unknown, failed } = await readTeachers(db, identityReads(env));
	return {
		initials: Object.fromEntries(teachers.map((row) => [row.cid, row.initials])),
		shared: Object.fromEntries(
			teachers.filter((row) => row.sharedInitials).map((row) => [row.cid, row.sharedInitials])
		),
		unknown,
		failed
	};
}

/** What a label shows for each teacher. */
async function labels() {
	const { teachers } = await readTeachers(db, identityReads(env));
	return Object.fromEntries(teachers.map((row) => [row.cid, row.labelInitials]));
}

describe('readTeachers', () => {
	it("gives each teacher identity's initials, a removed teacher included", async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', JAN, FEB);
		identity({
			'1000001': { sub: '1000001', preferred_name: 'Jo Rivera', operating_initials: 'jr' },
			'1000002': { sub: '1000002', preferred_name: null, operating_initials: 'KP' }
		});

		const { teachers } = await readTeachers(db, identityReads(env));

		expect(teachers.map((row) => [row.cid, row.initials, row.preferredName])).toEqual([
			['1000001', 'JR', 'Jo Rivera'],
			['1000002', 'KP', null]
		]);
	});

	it('gives no initials to a teacher with none, or one identity does not know', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', JAN);
		identity(usersWithInitials({ '1000001': null }));

		expect(await read()).toEqual({
			initials: { '1000001': null, '1000002': null },
			shared: {},
			unknown: ['1000002'],
			failed: []
		});
	});

	it('keeps a failed lookup apart from a teacher identity does not know', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', JAN);
		await teacher('1000003', JAN);
		identity({ ...usersWithInitials({ '1000001': 'JR' }), '1000002': 500 });

		expect(await read()).toEqual({
			initials: { '1000001': 'JR', '1000002': null, '1000003': null },
			shared: {},
			unknown: ['1000003'],
			failed: ['1000002']
		});
	});

	it('asks identity about each CID once for as long as the reads are kept', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', JAN);
		const fake = identity({ ...usersWithInitials({ '1000001': 'JR' }), '1000002': 'down' });
		const reads = identityReads(env);

		await readTeachers(db, reads);
		// Added between two reads, as the teacher sync does within a cron run.
		await teacher('1000003', JAN);
		const [second] = await Promise.all([readTeachers(db, reads), readTeachers(db, reads)]);

		const asked = fake.requests
			.map((request) => request.url)
			.filter((url) => url.startsWith(`${IDENTITY_URL}/api/users/`))
			.map((url) => url.slice(`${IDENTITY_URL}/api/users/`.length));
		expect(asked.sort()).toEqual(['1000001', '1000002', '1000003']);
		expect(second.failed).toEqual(['1000002']);
		expect(second.unknown).toEqual(['1000003']);
	});
});

describe('requireTeachers', () => {
	it('throws when any lookup failed', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', JAN);
		identity({ ...usersWithInitials({ '1000001': 'JR' }), '1000002': 500 });

		await expect(requireTeachers(db, identityReads(env))).rejects.toBeInstanceOf(
			InitialsUnavailable
		);
	});

	it('gives the teachers when identity answered for each, known or not', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', JAN);
		identity(usersWithInitials({ '1000001': 'JR' }));

		const teachers = await requireTeachers(db, identityReads(env));
		expect(teachers.map((row) => row.initials)).toEqual(['JR', null]);
	});
});

describe('a pair two teachers share', () => {
	it('stays with the teacher who joined first; the newer one has none', async () => {
		await teacher('1000001', FEB);
		await teacher('1000002', JAN);
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'JR' }));

		const { initials, shared } = await read();
		expect(initials).toEqual({ '1000001': null, '1000002': 'JR' });
		expect(shared).toEqual({ '1000001': { initials: 'JR', withCid: '1000002' } });
	});

	it('goes by when each joined the facility when they became teachers together', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', JAN);
		await teacher('1000003', JAN);
		await onRoster('1000001', 'Ana', '2025-06-01T00:00:00+00:00');
		await onRoster('1000002', 'Bo', '2024-06-01T00:00:00+00:00');
		// 1000003 has no `facility_joined_at`: they count as the newest.
		await onRoster('1000003', 'Cy', null);
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'JR', '1000003': 'JR' }));

		const { initials, shared } = await read();
		expect(initials).toEqual({ '1000001': null, '1000002': 'JR', '1000003': null });
		expect(shared).toEqual({
			'1000001': { initials: 'JR', withCid: '1000002' },
			'1000003': { initials: 'JR', withCid: '1000002' }
		});
	});

	it('goes to the lower CID when both dates are the same', async () => {
		await teacher('1000002', JAN);
		await teacher('1000001', JAN);
		await onRoster('1000001', 'Ana', '2025-06-01T00:00:00+00:00');
		await onRoster('1000002', 'Bo', '2025-06-01T00:00:00+00:00');
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'JR' }));

		expect((await read()).initials).toEqual({ '1000001': 'JR', '1000002': null });
	});

	it('holds all but the oldest of three', async () => {
		await teacher('1000001', MAR);
		await teacher('1000002', JAN);
		await teacher('1000003', FEB);
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'JR', '1000003': 'JR' }));

		const { initials, shared } = await read();
		expect(initials).toEqual({ '1000001': null, '1000002': 'JR', '1000003': null });
		expect(Object.keys(shared).sort()).toEqual(['1000001', '1000003']);
	});

	it.each([
		['first', JAN, FEB],
		['later', FEB, JAN]
	])(
		'is the active teacher’s when a removed teacher who joined %s has it too',
		async (_, removedJoined, activeJoined) => {
			await teacher('1000001', removedJoined, MAR);
			await teacher('1000002', activeJoined);
			identity(usersWithInitials({ '1000001': 'JR', '1000002': 'JR' }));

			// The removed teacher holds nobody, and no card naming the pair is theirs.
			const { initials, shared } = await read();
			expect(initials).toEqual({ '1000001': null, '1000002': 'JR' });
			expect(shared).toEqual({});
			// Their own labels still carry it.
			expect(await labels()).toEqual({ '1000001': 'JR', '1000002': 'JR' });
		}
	);

	it('stays a removed teacher’s, cards and labels, while nobody on the roster has it', async () => {
		await teacher('1000001', JAN, MAR);
		await teacher('1000002', FEB);
		await teacher('1000003', FEB, MAR);
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'KP', '1000003': 'JR' }));

		// Removed teachers are not compared with each other either.
		expect((await read()).initials).toEqual({ '1000001': 'JR', '1000002': 'KP', '1000003': 'JR' });
		expect(await labels()).toEqual({ '1000001': 'JR', '1000002': 'KP', '1000003': 'JR' });
	});

	it('shows no pair on the label of the newer holder on the roster', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', FEB);
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'JR' }));

		expect(await labels()).toEqual({ '1000001': 'JR', '1000002': null });
	});

	it('passes to the next in line at the read after the older holder is removed', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', FEB);
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'JR' }));
		expect((await read()).shared).toEqual({ '1000002': { initials: 'JR', withCid: '1000001' } });

		await db.update(teachersTable).set({ removedAt: MAR }).where(eq(teachersTable.cid, '1000001'));

		const { initials, shared } = await read();
		expect(initials).toEqual({ '1000001': null, '1000002': 'JR' });
		expect(shared).toEqual({});
	});

	it('is not shared by a teacher whose pair is another, or who has none', async () => {
		await teacher('1000001', JAN);
		await teacher('1000002', FEB);
		await teacher('1000003', FEB);
		identity(usersWithInitials({ '1000001': 'JR', '1000002': 'KP', '1000003': null }));

		expect((await read()).shared).toEqual({});
	});
});
