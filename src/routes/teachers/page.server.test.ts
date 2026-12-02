import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teacherQualificationsTable, teachersTable } from '$lib/db/schema/teachers';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	IDENTITY_ENV,
	fakeIdentity,
	testSession,
	usersWithInitials,
	type Reply
} from '$lib/testing/identity';
import { rosterMember } from '$lib/testing/seed';
import { Role } from '$lib/utils/permissions';
import { load } from './+page.server';

/**
 * `/teachers`, the teacher roster. In-memory D1, identity faked at `fetch`.
 * Made-up people.
 */

const MENTOR = '1000200';
const INSTRUCTOR = '1000201';
const LEFT = '1000202';

const admin = testSession({ cid: '3000002', name: 'Ria Admin' }, [Role.ADMIN]);

let db: Database;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	// Migration 0010 seeds a teacher roster; start from ours instead.
	await db.delete(teachersTable);
	await db.insert(teachersTable).values([
		{
			cid: MENTOR,
			roles: ['MTR'],
			joinedAt: new Date('2026-01-01T00:00:00Z'),
			studentSlots: 2,
			availability: 'Weekday evenings'
		},
		{ cid: INSTRUCTOR, roles: ['INS', 'MTR'], joinedAt: new Date('2026-02-01T00:00:00Z') },
		{
			cid: LEFT,
			roles: [],
			joinedAt: new Date('2025-01-01T00:00:00Z'),
			removedAt: new Date('2026-04-01T00:00:00Z')
		}
	]);
	await db
		.insert(rosterMembersTable)
		.values([
			rosterMember({ cid: MENTOR, firstName: 'Ada', lastName: 'Mentor' }),
			rosterMember({ cid: INSTRUCTOR, firstName: 'Ben', lastName: 'Instructor' }),
			rosterMember({ cid: LEFT, firstName: 'Cal', lastName: 'Left' })
		]);
	await db.insert(teacherQualificationsTable).values({
		id: 'q1',
		cid: MENTOR,
		code: 'S-GC',
		level: 'teacher',
		basis: 'manual'
	});
	await db.insert(enrollmentsTable).values({
		id: 'e1',
		cid: '1000299',
		course: 'S-GC',
		status: 'in-training',
		submittedName: 'Dee Student',
		teacher: 'AM'
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function identity(users: Record<string, Reply>) {
	vi.stubGlobal('fetch', fakeIdentity({ users }).fetch);
}

type LoadEvent = Parameters<typeof load>[0];
type Row = { cid: string; name: string; initials: string | null; levels: Record<string, unknown> };
type Data = {
	current: Row[];
	former: Row[];
	credentials: { code: string; name: string; kind: string }[];
	initialsUnread: boolean;
};

async function run(session = admin) {
	return (await load({
		locals: { db, session },
		platform: { env: IDENTITY_ENV }
	} as unknown as LoadEvent)) as unknown as Data;
}

describe('/teachers load', () => {
	it('gives a training admin the roster, with no TRK dropdowns: Health shows those', async () => {
		identity(usersWithInitials({ [MENTOR]: 'AM', [INSTRUCTOR]: 'BI', [LEFT]: 'CL' }));

		const data = await run();

		expect(data).not.toHaveProperty('dropdowns');
		expect(data.initialsUnread).toBe(false);
		expect(data.current.map((t) => [t.cid, t.name, t.initials])).toEqual([
			[MENTOR, 'Ada Mentor', 'AM'],
			[INSTRUCTOR, 'Ben Instructor', 'BI']
		]);
		expect(data.current[0]).toMatchObject({
			rating: 2,
			roles: ['MTR'],
			status: 'active',
			availability: 'Weekday evenings',
			slots: { total: 2, used: 1, available: 1 }
		});
		expect(data.current[0].levels['S-GC']).toBe('teacher');
		expect(data.former.map((t) => [t.cid, t.initials])).toEqual([[LEFT, 'CL']]);
	});

	it('heads certifications before endorsements, with their names', async () => {
		identity(usersWithInitials({}));

		const { credentials } = await run();
		const firstEndorsement = credentials.findIndex((c) => c.kind === 'endorsement');

		expect(firstEndorsement).toBeGreaterThan(0);
		expect(credentials.slice(firstEndorsement).every((c) => c.kind === 'endorsement')).toBe(true);
		expect(credentials[0]).toEqual({
			code: 'S-GC',
			name: 'Simple Ground Control',
			kind: 'certification'
		});
		expect(Object.keys((await run()).current[0].levels)).toEqual(credentials.map((c) => c.code));
	});

	it('flags initials unread while identity fails for one teacher, and shows that one none', async () => {
		identity({ ...usersWithInitials({ [MENTOR]: 'AM', [LEFT]: 'CL' }), [INSTRUCTOR]: 500 });

		const data = await run();

		expect(data.initialsUnread).toBe(true);
		expect(data.current.map((t) => [t.cid, t.initials])).toEqual([
			[MENTOR, 'AM'],
			[INSTRUCTOR, null]
		]);
	});

	it.each([
		['a teacher', [Role.INSTRUCTOR]],
		['certification staff', [Role.CERTIFICATIONS]],
		['a member with no role', []]
	])('sends %s home', async (_, roles) => {
		identity(usersWithInitials({}));

		await expect(run(testSession({ cid: MENTOR }, roles))).rejects.toMatchObject({
			status: 303,
			location: '/'
		});
	});
});
