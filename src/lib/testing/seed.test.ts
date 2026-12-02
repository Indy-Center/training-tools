import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teacherQualificationsTable, teachersTable } from '$lib/db/schema/teachers';
import { seedStudent } from './seed';

let db: Database;

beforeEach(() => {
	db = testDb();
});

/** These tests' people; the migrations seed teachers of their own. */
const OURS = new Set(['1000001', '1000002', '1000100', '1000101']);
const ours = <T extends { cid: string }>(rows: T[]) => rows.filter((row) => OURS.has(row.cid));

const all = async () => ({
	members: ours(await db.select().from(rosterMembersTable)).map((m) => m.cid),
	teachers: ours(await db.select().from(teachersTable)).map((t) => t.cid),
	qualifications: ours(await db.select().from(teacherQualificationsTable)).map((q) => [
		q.cid,
		q.code,
		q.level
	]),
	requests: (await db.select().from(enrollmentsTable)).map((r) => [
		r.id,
		r.cid,
		r.course,
		r.status,
		r.teacher,
		r.jiraIssueKey
	])
});

describe('seedStudent', () => {
	it('seeds the student, their teacher, the qualification and the request', async () => {
		const seeded = await seedStudent(db);

		expect(await all()).toEqual({
			members: ['1000100', '1000001'],
			teachers: ['1000001'],
			qualifications: [['1000001', 'S-GC', 'teacher']],
			requests: [['req-1', '1000100', 'S-GC', 'in-training', 'ST', 'TRK-1']]
		});
		expect(seeded.request?.submittedName).toBe('Jo Rivera');
		expect(seeded.users).toEqual({
			'1000001': { sub: '1000001', preferred_name: null, operating_initials: 'ST' }
		});
	});

	it('takes overrides, and a second student can share the teacher', async () => {
		await seedStudent(db);
		await seedStudent(db, {
			member: { cid: '1000101', firstName: 'Ash', lastName: 'Lee' },
			request: { id: 'req-2', jiraIssueKey: 'TRK-2', status: 'rating-exam', reInstructor: 'OT' }
		});

		const { requests, teachers } = await all();
		expect(teachers).toEqual(['1000001']);
		expect(requests[1]).toEqual(['req-2', '1000101', 'S-GC', 'rating-exam', 'ST', 'TRK-2']);
	});

	it('leaves out any row given as null', async () => {
		await seedStudent(db, {
			teacher: { cid: '1000002', initials: 'QX', roles: ['INS'] },
			teacherMember: null,
			qualification: null,
			request: { course: 'A-LC' }
		});

		expect(await all()).toEqual({
			members: ['1000100'],
			teachers: ['1000002'],
			qualifications: [],
			requests: [['req-1', '1000100', 'A-LC', 'in-training', 'QX', 'TRK-1']]
		});
	});

	it('seeds no qualification for Custom Training unless given one', async () => {
		await seedStudent(db, { request: { course: 'CUSTOM' } });
		await seedStudent(db, {
			member: { cid: '1000101' },
			request: { id: 'req-2', jiraIssueKey: 'TRK-2', course: 'CUSTOM' },
			qualification: { code: 'E-RC', level: 'evaluator' }
		});

		expect((await all()).qualifications).toEqual([['1000001', 'E-RC', 'evaluator']]);
	});
});
