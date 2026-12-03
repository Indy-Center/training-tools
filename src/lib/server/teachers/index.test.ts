import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teachersTable, type Teacher } from '$lib/db/schema/teachers';
import { rosterMembersTable } from '$lib/db/schema/roster';
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, fakeIdentity, usersWithInitials, type Reply } from '$lib/testing/identity';
import { assignmentsFor, diffProfile, findTeacherForStudent, identityReads } from './index';

const teacher: Teacher & { initials: string | null } = {
	cid: '100',
	roles: ['MTR'],
	status: 'active',
	initials: 'JR',
	availability: 'Weeknights',
	studentMessage: null,
	studentSlots: 2,
	joinedAt: new Date('2026-01-01T00:00:00Z'),
	removedAt: null,
	updatedAt: new Date('2026-01-01T00:00:00Z'),
	updatedBy: null
};

function enrollment(cid: string, teacherValue: string | null, status: string): Enrollment {
	return { cid, teacher: teacherValue, status, course: 'S-GC' } as Enrollment;
}

describe('diffProfile', () => {
	it('reports only fields that actually change', () => {
		expect(
			diffProfile(teacher, { availability: 'Weeknights', studentSlots: 3, status: 'active' })
		).toEqual([{ field: 'slots', from: 2, to: 3 }]);
	});

	it('treats an absent field as untouched, and null as clearing it', () => {
		expect(diffProfile(teacher, {})).toEqual([]);
		expect(diffProfile(teacher, { availability: null })).toEqual([
			{ field: 'availability', from: 'Weeknights', to: null }
		]);
	});

	it('covers the message to students', () => {
		expect(diffProfile(teacher, { studentMessage: 'Book at https://example.com' })).toEqual([
			{ field: 'message', from: null, to: 'Book at https://example.com' }
		]);
	});

	it('covers status', () => {
		expect(diffProfile(teacher, { status: 'loa' })).toEqual([
			{ field: 'status', from: 'active', to: 'loa' }
		]);
	});
});

describe('findTeacherForStudent', () => {
	const env: Partial<Env> = IDENTITY_ENV;
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db.delete(teachersTable);
		await db.insert(teachersTable).values([
			{ cid: '1000100', roles: ['MTR'], joinedAt: new Date('2026-01-01T00:00:00Z') },
			{
				cid: '1000101',
				roles: [],
				joinedAt: new Date('2025-01-01T00:00:00Z'),
				removedAt: new Date('2026-06-01T00:00:00Z')
			}
		]);
		await db.insert(rosterMembersTable).values(
			[
				['1000100', 'Jo', 'Rivera'],
				['1000101', 'Lee', 'Former']
			].map(([cid, firstName, lastName]) => ({
				cid,
				firstName,
				lastName,
				rating: 4,
				ratingShort: 'S3',
				membership: 'home' as const,
				facility: 'ZID',
				data: {} as never
			}))
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const identity = (users: Record<string, Reply>) =>
		vi.stubGlobal('fetch', fakeIdentity({ users }).fetch);
	const find = (value: string | null) => findTeacherForStudent(db, identityReads(env), value);
	const shown = (name: string | null, initials: string | null) => ({
		name,
		initials,
		pronouns: null
	});

	it("names the teacher whose initials identity holds, however the board's value is cased", async () => {
		identity(usersWithInitials({ '1000100': 'JR', '1000101': 'LF' }));

		expect(await find(' jr ')).toEqual(shown('Jo Rivera', 'JR'));
		expect(await find('1000100')).toEqual(shown('Jo Rivera', 'JR'));
	});

	it('names a former teacher by the initials identity still holds for them', async () => {
		identity(usersWithInitials({ '1000100': 'JR', '1000101': 'LF' }));

		expect(await find('LF')).toEqual(shown('Lee Former', 'LF'));
	});

	it('takes a pair a current and a former teacher both hold as the current teacher’s', async () => {
		identity(usersWithInitials({ '1000100': 'JR', '1000101': 'JR' }));

		expect(await find('JR')).toEqual(shown('Jo Rivera', 'JR'));
	});

	it('gives a value nobody holds back as a name, and asks nothing for no value', async () => {
		identity(usersWithInitials({ '1000100': 'JR' }));

		expect(await find('VATUSA')).toEqual(shown('VATUSA', null));
		expect(await find(null)).toBeNull();
	});

	it('shows the initials alone while identity cannot be asked', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		identity({ '1000100': 'down', '1000101': 'down' });

		expect(await find('JR')).toEqual(shown(null, 'JR'));
	});
});

describe('assignmentsFor', () => {
	it('lists students assigned by initials or CID, and counts slots from in-training only', () => {
		const result = assignmentsFor(teacher, [
			enrollment('1', 'JR', 'in-training'),
			enrollment('2', '100', 'in-training'),
			enrollment('3', 'JR', 'rating-exam'),
			enrollment('4', 'SW', 'in-training')
		]);
		expect(result.students.map((row) => row.cid)).toEqual(['1', '2', '3']);
		expect(result.inTraining).toBe(2);
		expect(result.selfAssigned).toBeNull();
	});

	// Teachers can be students. Being a student somewhere else changes
	// nothing; being assigned to yourself is a board mistake, shown not counted.
	it('never counts a teacher as their own student', () => {
		const own = enrollment('100', 'JR', 'in-training');
		const result = assignmentsFor(teacher, [own, enrollment('1', 'JR', 'in-training')]);
		expect(result.students.map((row) => row.cid)).toEqual(['1']);
		expect(result.inTraining).toBe(1);
		expect(result.selfAssigned).toBe(own);
	});

	it("ignores a teacher's own enrollment with someone else", () => {
		const result = assignmentsFor(teacher, [enrollment('100', 'SW', 'in-training')]);
		expect(result.students).toEqual([]);
		expect(result.selfAssigned).toBeNull();
	});
});
