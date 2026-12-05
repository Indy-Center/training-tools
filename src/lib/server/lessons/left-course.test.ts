import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { seedGradesheet, seedStudent } from '$lib/testing/seed';
import { filedLessons, getGradesheet, lastLesson, namedLessons } from './gradesheets';
import { rejudgeRequest } from './rejudging';

/**
 * A request's lessons are its gradesheets on the course it is on now: after
 * Change course the old course's stay as records and count towards nothing.
 * On the in-memory D1; everything is made up.
 */

let db: Database;

const second = {
	id: 'sheet-2',
	startedAt: new Date('2026-11-11T15:00:00Z'),
	filedAt: new Date('2026-11-11T15:00:00Z')
};

beforeEach(async () => {
	db = testDb();
	await seedStudent(db, { request: { status: 'in-training' } });
	await seedGradesheet(db);
	await seedGradesheet(db, second);
});

const changeCourse = () =>
	db
		.update(enrollmentsTable)
		.set({ course: 'S-LC', lessonPasses: {} })
		.where(eq(enrollmentsTable.id, 'req-1'));

describe('a request that changed course', () => {
	it('has no lessons from the old course, and no last lesson', async () => {
		expect((await filedLessons(db, 'req-1')).map((l) => l.id)).toEqual(['sheet-1', 'sheet-2']);
		expect((await lastLesson(db, 'req-1'))?.id).toBe('sheet-2');

		await changeCourse();

		expect(await filedLessons(db, 'req-1')).toEqual([]);
		expect(await namedLessons(db, 'req-1')).toEqual([]);
		expect(await lastLesson(db, 'req-1')).toBeNull();
	});

	it('still has the old gradesheets as records', async () => {
		await changeCourse();
		expect((await getGradesheet(db, 'sheet-1'))?.course).toBe('S-GC');
		expect((await getGradesheet(db, 'sheet-2'))?.course).toBe('S-GC');
	});

	it('holds only the new course’s plans in its passes after a filing there', async () => {
		await changeCourse();
		const filed = {
			id: 'sheet-new',
			planId: 'plan-x-lc-1',
			startedAt: new Date('2026-11-12T15:00:00Z'),
			minimumPosition: 3,
			lines: [{ taskId: 'n1', required: true, mark: { position: 3, number: 3, label: 'Steady' } }]
		};
		const request = (await db.select().from(enrollmentsTable))[0];

		const next = await rejudgeRequest(db, request, { filed: filed as never });

		expect(Object.keys(next.passes)).toEqual(['plan-x-lc-1']);
	});
});
