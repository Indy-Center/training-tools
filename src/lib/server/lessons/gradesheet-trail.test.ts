import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { testSession } from '$lib/testing/identity';
import { rosterMember, seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { recordTrail, TIER_2_TRAIL } from '$lib/trails';
import { gradesheetTrail } from './gradesheet-trail';

/** The trails above a gradesheet and its Correct page, as each who. Everyone is made up. */

const ADMIN = '1000900';
const OTHER_TEACHER = '1000002';

let db: Database;

const trail = async (cid: string, roles: string[] = [], correct = false) => {
	const [sheet] = await db.select().from(gradesheetsTable).limit(1);
	return gradesheetTrail(db, testSession({ cid }, roles), sheet, { correct });
};

beforeEach(async () => {
	db = testDb();
	await seedStudent(db, { request: { status: 'in-training' } });
	await seedGradesheet(db);
	await db.insert(rosterMembersTable).values(rosterMember({ cid: ADMIN }));
});

describe('the trail above a gradesheet', () => {
	it('runs from Students for a training admin, each crumb but the last a link', async () => {
		expect(await trail(ADMIN, ['training:admin'])).toEqual([
			{ href: '/students', label: 'Students' },
			{ href: `/students/${STUDENT.cid}`, label: 'Jo Rivera' },
			{ href: `/students/${STUDENT.cid}/enrollments/TRK-1`, label: 'S-GC, TRK-1' },
			{ href: '/gradesheets/sheet-1', label: 'X-GC-1' }
		]);
	});

	it('runs from Teach for a teacher without the Students link', async () => {
		expect(await trail(TEACHER.cid)).toEqual([
			{ href: '/teach', label: 'Teach' },
			{ href: expect.stringMatching(/^\/students\//), label: 'Jo Rivera' },
			{ href: `/students/${STUDENT.cid}/enrollments/TRK-1`, label: 'S-GC, TRK-1' },
			{ href: '/gradesheets/sheet-1', label: 'X-GC-1' }
		]);
	});

	it('runs from Students for whoever has that link, though not an admin', async () => {
		const [first] = await trail(ADMIN, ['training:certifications:edit']);
		expect(first).toEqual({ href: '/students', label: 'Students' });
	});

	it('shows the request as plain text to a teacher the request page is closed to', async () => {
		const items = await trail(OTHER_TEACHER);
		expect(items.map((item) => item.label)).toEqual([
			'Teach',
			'Jo Rivera',
			'S-GC, TRK-1',
			'X-GC-1'
		]);
		expect(items[2]).toEqual({ href: null, label: 'S-GC, TRK-1' });
	});

	it('leaves the request out when it has no card', async () => {
		await db.update(enrollmentsTable).set({ jiraIssueKey: null });
		expect((await trail(ADMIN, ['training:admin'])).map((item) => item.label)).toEqual([
			'Students',
			'Jo Rivera',
			'X-GC-1'
		]);
	});

	it('runs from Your training for the student, with no request', async () => {
		expect(await trail(STUDENT.cid)).toEqual([
			{ href: '/', label: 'Your training' },
			{ href: '/records', label: 'Training records' },
			{ href: '/gradesheets/sheet-1', label: 'X-GC-1' }
		]);
	});

	it('ends Correct on its own crumb, with the lesson plan linking to the gradesheet', async () => {
		const items = await trail(ADMIN, ['training:admin'], true);
		expect(items.slice(-2)).toEqual([
			{ href: '/gradesheets/sheet-1', label: 'X-GC-1' },
			{ href: '/gradesheets/sheet-1/correct', label: 'Correct' }
		]);
		expect(items[0]).toEqual({ href: '/students', label: 'Students' });
	});
});

describe('the student’s own trails', () => {
	it('names a record under Training records', () => {
		expect(recordTrail('70001', 'Network monitoring')).toEqual([
			{ href: '/', label: 'Your training' },
			{ href: '/records', label: 'Training records' },
			{ href: '/records/70001', label: 'Network monitoring' }
		]);
	});

	it('puts the Tier 2 page under Your training', () => {
		expect(TIER_2_TRAIL).toEqual([
			{ href: '/', label: 'Your training' },
			{ href: '/enroll/tier-2', label: 'Tier 2 Center' }
		]);
	});
});
