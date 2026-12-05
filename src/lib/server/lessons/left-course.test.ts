import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { ownTimelineSteps, type OwnEdition } from '$lib/server/enrollments/own-request';
import { panelGradesheets } from '$lib/server/training-records';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { filedLessons, getGradesheet, lastLesson, namedLessons } from './gradesheets';

/**
 * A request's lessons are its gradesheets on the course it is on now: after
 * Change course the old course's stay as records and count towards nothing.
 * On the in-memory D1; everything is made up. A filing after the change is
 * tested through Finish (`teach/lesson/[id]/finish/page.server.test.ts`).
 */

let db: Database;

const NOW = new Date('2026-11-20T18:00:00Z');
const PLAN = { id: 'plan-x-gc-1', code: 'X-GC-1', title: 'Made-up lesson X-GC-1', isExam: false };
const READ = {
	unreadable: false,
	edition: { modules: [{ lessonPlans: [PLAN] }] }
} as unknown as OwnEdition;

const second = {
	id: 'sheet-2',
	startedAt: new Date('2026-11-11T15:00:00Z'),
	filedAt: new Date('2026-11-11T15:00:00Z')
};

beforeEach(async () => {
	db = testDb();
	vi.stubGlobal('fetch', fakeVatusaRecords({ [STUDENT.cid]: [] }).fetch);
	await seedStudent(db, { request: { status: 'in-training' } });
	await seedGradesheet(db);
	await seedGradesheet(db, second);
});

afterEach(() => vi.unstubAllGlobals());

const changeCourse = () =>
	db
		.update(enrollmentsTable)
		.set({ course: 'S-LC', lessonPasses: {} })
		.where(eq(enrollmentsTable.id, 'req-1'));

const timeline = async () => {
	const [request] = await db
		.select()
		.from(enrollmentsTable)
		.where(eq(enrollmentsTable.id, 'req-1'));
	const steps = await ownTimelineSteps(
		{ VATUSA_API_KEY: 'made-up-key' },
		db,
		request,
		READ,
		{ examiner: null, next: null },
		NOW
	);
	return steps.filter((step) => step.key.startsWith('lesson:'));
};

describe('a request that changed course', () => {
	it('has no lessons from the old course, no last lesson and none on its timeline', async () => {
		expect((await filedLessons(db, 'req-1')).map((l) => l.id)).toEqual(['sheet-1', 'sheet-2']);
		expect((await lastLesson(db, 'req-1'))?.id).toBe('sheet-2');
		expect((await timeline()).map((step) => step.key)).toContain('lesson:sheet-1');

		await changeCourse();

		expect(await filedLessons(db, 'req-1')).toEqual([]);
		expect(await namedLessons(db, 'req-1')).toEqual([]);
		expect(await lastLesson(db, 'req-1')).toBeNull();
		expect(await timeline()).toEqual([]);
	});

	it('still lists the old gradesheets in Training records, by request and by student', async () => {
		await changeCourse();
		const session = testSession({ cid: '1000900' }, ['training:admin']);

		for (const of of [{ enrollmentId: 'req-1' }, { cid: STUDENT.cid }]) {
			const sheets = await panelGradesheets(db, session, of);
			expect(sheets.map((sheet) => sheet.id)).toEqual(['sheet-1', 'sheet-2']);
		}
		expect((await getGradesheet(db, 'sheet-1'))?.course).toBe('S-GC');
	});
});
