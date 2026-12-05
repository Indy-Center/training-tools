import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { planStandings } from '$lib/passing';
import { ownTimelineSteps, type OwnEdition } from '$lib/server/enrollments/own-request';
import { readOwnRecords } from '$lib/server/own-records';
import { testDb } from '$lib/server/test-db';
import { panelGradesheets } from '$lib/server/training-records';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { getGradesheet, lastLesson, namedLessons } from './gradesheets';

/**
 * One source for a result: every reader that shows a gradesheet's result
 * shows `gradesheets.result` as stored, and none judges it again from the
 * lines. In-memory D1; VATUSA faked at `fetch`. Everything is made up.
 */

afterEach(() => vi.unstubAllGlobals());

const ENV = { VATUSA_API_KEY: 'made-up-key' };
const NOW = new Date('2026-11-20T18:00:00Z');
const PLAN = { id: 'plan-x-gc-1', code: 'X-GC-1', title: 'Made-up lesson X-GC-1', isExam: false };
const READ = {
	unreadable: false,
	edition: { modules: [{ lessonPlans: [PLAN] }] }
} as unknown as OwnEdition;

/**
 * Two lessons on one plan whose stored results are not what their lines alone
 * would give: the first, every task at the minimum, stored incomplete; the
 * later one, a task below the minimum, stored not passed (judged from the
 * lines, the first would pass and the second be a repeat already passed).
 */
async function seed() {
	const db = testDb();
	await seedStudent(db, { request: { createdAt: new Date('2026-11-01T12:00:00Z') } });
	await seedGradesheet(db, { result: 'incomplete' });
	await seedGradesheet(db, {
		id: 'sheet-2',
		startedAt: new Date('2026-11-12T15:00:00Z'),
		filedAt: new Date('2026-11-12T16:00:00Z'),
		result: 'not-passed',
		lines: [
			{
				taskId: 'plan-x-gc-1-t1',
				number: '1.1',
				name: 'Issue a made-up clearance',
				required: true,
				mark: { position: 1, number: 1, label: 'Starting' },
				reason: 'skill',
				comment: ''
			}
		]
	});
	vi.stubGlobal('fetch', fakeVatusaRecords({ [STUDENT.cid]: [] }).fetch);
	return db;
}

describe('each reader that shows a result reads the same value for the same gradesheet', () => {
	it('the gradesheet, the last lesson, the lessons a page rolls up', async () => {
		const db = await seed();

		expect((await getGradesheet(db, 'sheet-1'))?.result).toBe('incomplete');
		expect((await getGradesheet(db, 'sheet-2'))?.result).toBe('not-passed');
		expect(await lastLesson(db, 'req-1')).toMatchObject({ id: 'sheet-2', result: 'not-passed' });

		const lessons = await namedLessons(db, 'req-1');
		expect(lessons.map((lesson) => [lesson.id, lesson.result])).toEqual([
			['sheet-1', 'incomplete'],
			['sheet-2', 'not-passed']
		]);
		// Lesson plans: the latest lesson's stored result.
		expect(planStandings([PLAN], lessons, []).map((row) => row.standing)).toEqual(['not-passed']);
	});

	it('Training records, of the request and of the student, for staff', async () => {
		const db = await seed();
		const session = testSession({ cid: '1000900' }, ['training:admin']);
		const expected = [
			['sheet-1', { label: 'Incomplete', variant: 'yellow' }],
			['sheet-2', { label: 'Not passed', variant: 'orange' }]
		];

		for (const of of [{ enrollmentId: 'req-1' }, { cid: STUDENT.cid }]) {
			const sheets = await panelGradesheets(db, session, of);
			expect(sheets.map((sheet) => [sheet.id, sheet.result])).toEqual(expected);
		}
	});

	it('the student’s own records and timeline', async () => {
		const db = await seed();

		const records = await readOwnRecords(db, ENV, STUDENT.cid, { now: NOW });
		expect(
			records.rows
				.map((row) => [row.key, row.result?.label])
				.sort((a, b) => (a[0]! < b[0]! ? -1 : 1))
		).toEqual([
			['gradesheet:sheet-1', 'Incomplete'],
			['gradesheet:sheet-2', 'Not passed']
		]);

		const [request] = await db
			.select()
			.from(enrollmentsTable)
			.where(eq(enrollmentsTable.id, 'req-1'));
		const steps = await ownTimelineSteps(
			ENV,
			db,
			request,
			READ,
			{ examiner: null, next: null },
			NOW
		);
		expect(
			steps
				.filter((step) => step.key.startsWith('lesson:'))
				.map((step) => [step.key, step.state, step.said])
		).toEqual([
			['lesson:sheet-1', 'unmet', 'incomplete'],
			['lesson:sheet-2', 'unmet', 'not passed']
		]);
	});

	it('the timeline lists a plan as passed by the request’s passes, not by its lessons', async () => {
		const db = await seed();
		await db
			.update(enrollmentsTable)
			.set({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } })
			.where(eq(enrollmentsTable.id, 'req-1'));
		const [request] = await db
			.select()
			.from(enrollmentsTable)
			.where(eq(enrollmentsTable.id, 'req-1'));

		const steps = await ownTimelineSteps(
			ENV,
			db,
			request,
			READ,
			{ examiner: null, next: null },
			NOW
		);
		expect(steps.some((step) => step.key === 'plan:plan-x-gc-1')).toBe(false);
	});
});
