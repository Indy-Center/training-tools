import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { certificationsTable } from '$lib/db/schema/certifications';
import { teachersTable } from '$lib/db/schema/teachers';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, fakeIdentity, type Reply } from '$lib/testing/identity';
import { getGroupsPanel, readGroups } from './groups';

// Made-up people; nothing here is a real controller.
const JOINED = new Date('2026-01-01T00:00:00Z');

const person = (cid: string, first: string, last: string, nameprivacy = false) => ({
	cid,
	firstName: first,
	lastName: last,
	rating: 4,
	ratingShort: 'S3',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { flag_nameprivacy: nameprivacy, roles: [] } as never
});

let ids = 0;
const credential = (cid: string, code: 'S-GC' | 'A-GC' | 'S-LC', extra = {}) => ({
	id: `c${++ids}`,
	cid,
	code,
	kind: code === 'S-LC' ? ('endorsement' as const) : ('certification' as const),
	grantBasis: 'manual' as const,
	...extra
});

const enrollment = (
	cid: string,
	status: 'in-training' | 'rating-exam' | 'needs-catp' | 'waitlist',
	teacher: string
) => ({
	id: `e${++ids}`,
	cid,
	course: 'S-GC' as const,
	status,
	submittedName: 'Student',
	teacher
});

const env: Partial<Env> = IDENTITY_ENV;

/** Identity's answers by CID; anyone not given has never signed in. */
function identity(users: Record<string, Reply>) {
	vi.stubGlobal('fetch', fakeIdentity({ users }).fetch);
}

/** What identity has for the three teachers these tests add. */
const TEACHERS: Record<string, Reply> = {
	'1000100': { sub: '1000100', preferred_name: 'Jo Rivera', operating_initials: 'JR' },
	'1000101': { sub: '1000101', preferred_name: null, operating_initials: 'SW' },
	'1000102': { sub: '1000102', preferred_name: null, operating_initials: 'XX' }
};

beforeEach(() => {
	identity(TEACHERS);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('readGroups', () => {
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		// Migration 0010 seeds the real teacher roster; start from ours instead.
		await db.delete(teachersTable);

		await db
			.insert(rosterMembersTable)
			.values([
				person('1000100', 'Joanna', 'Rivera'),
				person('1000101', 'Sam', 'Wu'),
				person('1000201', 'Ann', 'Lee'),
				person('1000202', 'Ben', 'Ode'),
				{ ...person('1000203', 'Cy', 'Gone'), removedAt: new Date('2026-10-01T00:00:00Z') }
			]);
		await db
			.insert(certificationsTable)
			.values([
				credential('1000201', 'A-GC'),
				credential('1000202', 'S-GC', { needsReview: true }),
				credential('1000202', 'S-LC', { revokedAt: new Date('2026-10-01T00:00:00Z') }),
				credential('1000203', 'A-GC')
			]);
		await db.insert(teachersTable).values([
			{ cid: '1000100', roles: ['MTR'], joinedAt: JOINED, updatedAt: JOINED },
			{
				cid: '1000101',
				roles: ['INS'],
				status: 'loa',
				joinedAt: JOINED,
				updatedAt: JOINED
			},
			{
				cid: '1000102',
				roles: ['MTR'],
				joinedAt: JOINED,
				updatedAt: JOINED,
				removedAt: new Date('2026-11-01T00:00:00Z')
			}
		]);
		await db
			.insert(enrollmentsTable)
			.values([
				enrollment('1000201', 'in-training', 'JR'),
				enrollment('1000202', 'waitlist', 'JR'),
				enrollment('1000203', 'rating-exam', 'SW'),
				enrollment('1000204', 'needs-catp', 'SW')
			]);
	});

	it('serves credential holders top down; removed members and revoked credentials count for nothing', async () => {
		const { groups } = await readGroups(db, env);
		const members = (key: string) => groups.find((group) => group.key === key)?.members;

		expect(members('credential:S-GC')).toEqual(['1000201', '1000202']);
		expect(members('credential:A-GC')).toEqual(['1000201']);
		expect(members('credential:S-LC')).toEqual([]);
	});

	it('serves each teacher on the roster with their assigned students and a room', async () => {
		const { groups } = await readGroups(db, env);

		expect(groups.filter((group) => group.key.startsWith('teacher:'))).toEqual([
			{
				key: 'teacher:1000100',
				name: 'JR',
				members: ['1000100', '1000201'],
				room: { name: 'Jo Rivera', fallbackName: 'Jo 1000100' }
			},
			{
				key: 'teacher:1000101',
				name: 'SW',
				members: ['1000101', '1000203', '1000204'],
				room: { name: 'Sam Wu', fallbackName: 'Sam 1000101' }
			}
		]);
	});

	const teacherGroup = async (cid: string) =>
		(await readGroups(db, env)).groups.find((group) => group.key === `teacher:${cid}`);

	/** Why each teacher's group is held, as `/admin` is told: null for one that isn't. */
	const heldWhy = async () =>
		Object.fromEntries(
			(await getGroupsPanel(db, env))
				.filter((group) => group.key.startsWith('teacher:'))
				.map((group) => [group.key.slice('teacher:'.length), group.held])
		);

	it("names each room's group from identity's initials, not anything kept here", async () => {
		identity({
			...TEACHERS,
			'1000100': { sub: '1000100', preferred_name: 'Jo Rivera', operating_initials: 'ZQ' }
		});
		// The card still says JR, which is nobody's now: the student isn't theirs.
		expect(await teacherGroup('1000100')).toEqual({
			key: 'teacher:1000100',
			name: 'ZQ',
			members: ['1000100'],
			room: { name: 'Jo Rivera', fallbackName: 'Jo 1000100' }
		});
	});

	it.each([
		['has no initials in identity', { sub: '1000100', operating_initials: null }],
		['has never signed in to identity', 404]
	] as [string, Reply][])('holds the group of a teacher who %s', async (_, reply) => {
		identity({ ...TEACHERS, '1000100': reply });

		expect(await teacherGroup('1000100')).toMatchObject({ name: '1000100', hold: true });
		expect(await teacherGroup('1000101')).not.toHaveProperty('hold');
		// They have a name for a room (the roster's), so it is the initials that hold them.
		expect(await heldWhy()).toEqual({ '1000100': 'no-initials', '1000101': null });
	});

	/** A second teacher on the roster since June, with a name for a room. */
	const addNewerTeacher = async () => {
		await db.insert(rosterMembersTable).values(person('1000103', 'Kit', 'Newer'));
		await db
			.insert(teachersTable)
			.values({ cid: '1000103', roles: ['MTR'], joinedAt: new Date('2026-06-01T00:00:00Z') });
	};

	it('holds the newer holder of a shared pair, and leaves the older one their students', async () => {
		await addNewerTeacher();
		identity({ ...TEACHERS, '1000103': { sub: '1000103', operating_initials: 'JR' } });

		expect(await teacherGroup('1000100')).toEqual({
			key: 'teacher:1000100',
			name: 'JR',
			members: ['1000100', '1000201'],
			room: { name: 'Jo Rivera', fallbackName: 'Jo 1000100' }
		});
		// Their room is known, and kept as it is: nothing but the shared pair holds them.
		expect(await teacherGroup('1000103')).toEqual({
			key: 'teacher:1000103',
			name: '1000103',
			members: ['1000103'],
			room: { name: 'Kit Newer', fallbackName: 'Kit 1000103' },
			hold: true
		});
		expect(await heldWhy()).toEqual({
			'1000100': null,
			'1000101': null,
			'1000103': 'shared-initials'
		});
	});

	it('holds neither once the newer holder has a pair of their own', async () => {
		await addNewerTeacher();
		identity({ ...TEACHERS, '1000103': { sub: '1000103', operating_initials: 'KN' } });

		expect(await teacherGroup('1000103')).toEqual({
			key: 'teacher:1000103',
			name: 'KN',
			members: ['1000103'],
			room: { name: 'Kit Newer', fallbackName: 'Kit 1000103' }
		});
	});

	it('holds every teacher group when one lookup failed, and serves credential groups as usual', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		// A removed teacher's lookup: any teacher's failure holds them all.
		identity({ ...TEACHERS, '1000102': 500 });
		const { groups } = await readGroups(db, env);

		const teachers = groups.filter((group) => group.key.startsWith('teacher:'));
		expect(teachers.map((group) => [group.key, group.hold])).toEqual([
			['teacher:1000100', true],
			['teacher:1000101', true]
		]);
		expect(groups.find((group) => group.key === 'credential:S-GC')).toEqual(
			expect.objectContaining({ members: ['1000201', '1000202'] })
		);
		expect(groups.filter((group) => group.key.startsWith('credential:') && group.hold)).toEqual([]);
	});

	it("holds the newer holder's group while the older holder's lookup is failing", async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await addNewerTeacher();
		identity({
			...TEACHERS,
			'1000100': 'down',
			'1000103': { sub: '1000103', operating_initials: 'JR' }
		});

		// Without the hold, JR would pass to 1000103 for the length of the outage:
		// they have a room's name and, as far as this read can tell, a pair of their own.
		expect(await teacherGroup('1000103')).toEqual({
			key: 'teacher:1000103',
			name: 'JR',
			members: ['1000103', '1000201'],
			room: { name: 'Kit Newer', fallbackName: 'Kit 1000103' },
			hold: true
		});
		expect(await teacherGroup('1000100')).toMatchObject({ hold: true });
		expect(await heldWhy()).toEqual({
			'1000100': 'name-uncertain',
			'1000101': 'name-uncertain',
			'1000103': 'name-uncertain'
		});
	});
});
