import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { teacherQualificationsTable } from '$lib/db/schema/teachers';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import {
	CORRECTION_CLOSED,
	CORRECTION_LATER_FILED,
	correctionAccess,
	saveCorrection
} from './corrections';
import { getGradesheet } from './gradesheets';
import { owesCardMove } from './card-moves';

/**
 * Who may correct a gradesheet, and saving a correction with what it changes
 * for the request, on the in-memory D1. Every person and lesson is made up.
 */

const ADMIN = '1000900';
const OTHER_TEACHER = '1000002';
const NOW = new Date('2026-11-12T12:00:00Z');
const point = (position: number) => ({
	position,
	number: position,
	label: ['Not yet', 'Nearly', 'Steady', 'Sharp'][position - 1]
});

let db: Database;

const asTeacher = (cid = TEACHER.cid) => testSession({ cid });
const asAdmin = () => testSession({ cid: ADMIN }, ['training:admin']);
const load = async (id = 'sheet-1') => (await getGradesheet(db, id))!;

beforeEach(async () => {
	db = testDb();
	await seedStudent(db, { request: { status: 'in-training' } });
});

describe('correctionAccess', () => {
	it('lets its teacher correct it, and an admin always', async () => {
		await seedGradesheet(db);
		expect(await correctionAccess(db, asTeacher(), await load())).toEqual({ ok: true });
		expect(await correctionAccess(db, asAdmin(), await load())).toEqual({ ok: true });
	});

	it('is a 404 for the student, another teacher and staff who aren’t admins', async () => {
		await seedGradesheet(db);
		const sheet = await load();
		for (const session of [
			testSession({ cid: STUDENT.cid }),
			asTeacher(OTHER_TEACHER),
			testSession({ cid: '1000800' }, ['training:students:manage'])
		]) {
			expect(await correctionAccess(db, session, sheet)).toEqual({ ok: false, status: 404 });
		}
	});

	it('is a 404 for its teacher once they are off the teacher roster', async () => {
		await seedGradesheet(db);
		const { teachersTable } = await import('$lib/db/schema/teachers');
		await db
			.update(teachersTable)
			.set({ removedAt: NOW })
			.where(eq(teachersTable.cid, TEACHER.cid));
		expect(await correctionAccess(db, asTeacher(), await load())).toEqual({
			ok: false,
			status: 404
		});
		expect(await correctionAccess(db, asAdmin(), await load())).toEqual({ ok: true });
	});

	it('is a 404 for its teacher once their qualification on the course has ended', async () => {
		await seedGradesheet(db);
		expect(await correctionAccess(db, asTeacher(), await load())).toEqual({ ok: true });
		await db
			.update(teacherQualificationsTable)
			.set({ endedAt: NOW })
			.where(eq(teacherQualificationsTable.cid, TEACHER.cid));
		expect(await correctionAccess(db, asTeacher(), await load())).toEqual({
			ok: false,
			status: 404
		});
		expect(await correctionAccess(db, asAdmin(), await load())).toEqual({ ok: true });
	});

	it('tells its teacher, but not an admin, that a later gradesheet is filed', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			filedAt: new Date('2026-11-11T15:00:00Z'),
			startedAt: new Date('2026-11-11T15:00:00Z')
		});
		expect(await correctionAccess(db, asTeacher(), await load())).toEqual({
			ok: false,
			status: 403,
			message: CORRECTION_LATER_FILED
		});
		expect(CORRECTION_LATER_FILED).toBe(
			'A later gradesheet is filed, so only a training admin can correct this one.'
		);
		expect(await correctionAccess(db, asAdmin(), await load())).toEqual({ ok: true });
		// The later one itself is the latest, so its teacher still may.
		expect(await correctionAccess(db, asTeacher(), await load('sheet-2'))).toEqual({ ok: true });
	});

	it('leaves a closed request to an admin', async () => {
		await seedGradesheet(db);
		await db.update(enrollmentsTable).set({ status: 'completed' });
		expect(await correctionAccess(db, asTeacher(), await load())).toEqual({
			ok: false,
			status: 403,
			message: CORRECTION_CLOSED
		});
		expect(CORRECTION_CLOSED).toBe(
			'This request is closed, so only a training admin can correct its gradesheets.'
		);
		expect(await correctionAccess(db, asAdmin(), await load())).toEqual({ ok: true });
	});
});

describe('saveCorrection', () => {
	const change = (over: Partial<Parameters<typeof saveCorrection>[1]> = {}) => ({
		id: 'sheet-1',
		revision: 0,
		byCid: ADMIN,
		values: {
			lines: [
				{
					taskId: 'plan-x-gc-1-t1',
					number: '1.1',
					name: 'Issue a made-up clearance',
					required: true,
					mark: point(1),
					reason: 'skill' as const,
					comment: 'Missed it.'
				}
			],
			startedAt: new Date('2026-11-10T16:00:00Z'),
			durationMinutes: 45,
			location: 'classroom' as const,
			scenarioName: null as string | null,
			difficulty: null as 'easy' | 'medium' | 'hard' | null,
			position: 'ZID_TWR',
			generalComments: 'Changed.',
			result: 'not-passed' as const
		},
		enrollment: { lessonPasses: {} as Record<string, string>, revision: 0 },
		results: {} as Record<string, 'passed' | 'not-passed' | 'neutral'>,
		vatusaOwed: false,
		vatusaLive: false,
		...over
	});

	it('saves the fields, who corrected and when, and moves the revision on', async () => {
		await seedGradesheet(db);
		await db.update(enrollmentsTable).set({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });

		expect(await saveCorrection(db, change(), NOW)).toEqual({ saved: true });

		const sheet = await load();
		expect(sheet).toMatchObject({
			revision: 1,
			correctedByCid: ADMIN,
			correctedAt: NOW,
			durationMinutes: 45,
			position: 'ZID_TWR',
			generalComments: 'Changed.',
			result: 'not-passed',
			// Never changed by a correction.
			cid: STUDENT.cid,
			lessonPlanId: 'plan-x-gc-1',
			nextPlanCode: 'X-GC-2',
			vatusaUpdateSince: null
		});
		expect(sheet.startedAt).toEqual(new Date('2026-11-10T16:00:00Z'));
		const request = await db.query.enrollmentsTable.findFirst();
		expect(request?.lessonPasses).toEqual({});
		// Next is the request's own and stays.
		expect(request?.nextLessonPlanId ?? null).toBeNull();
	});

	it('refuses one made from an older revision and writes nothing', async () => {
		await seedGradesheet(db);
		await db.update(enrollmentsTable).set({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });
		await saveCorrection(db, change(), NOW);

		const again = await saveCorrection(
			db,
			change({ byCid: OTHER_TEACHER, enrollment: { lessonPasses: { zz: 'x' }, revision: 1 } }),
			new Date('2026-11-12T13:00:00Z')
		);

		expect(again).toEqual({ saved: false });
		expect(await load()).toMatchObject({ revision: 1, correctedByCid: ADMIN, correctedAt: NOW });
		expect((await db.query.enrollmentsTable.findFirst())?.lessonPasses).toEqual({});
	});

	it('keeps the other lessons’ results in step', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			result: 'passed',
			filedAt: new Date('2026-11-11T15:00:00Z')
		});
		await saveCorrection(db, change({ results: { 'sheet-2': 'neutral' } }), NOW);
		expect((await load('sheet-2')).result).toBe('neutral');
		expect((await load('sheet-2')).revision).toBe(0);
	});

	it('saves where it was taught, its scenario and its difficulty', async () => {
		await seedGradesheet(db);
		const { values } = change();

		await saveCorrection(
			db,
			change({
				values: {
					...values,
					location: 'sweatbox',
					scenarioName: 'A quiet morning',
					difficulty: 'easy'
				}
			}),
			NOW
		);
		expect(await load()).toMatchObject({
			revision: 1,
			location: 'sweatbox',
			scenarioName: 'A quiet morning',
			difficulty: 'easy'
		});

		// Out of the sweatbox, the scenario and difficulty are cleared.
		await saveCorrection(
			db,
			change({
				revision: 1,
				enrollment: { lessonPasses: {}, revision: 1 },
				values: { ...values, location: 'live' }
			}),
			NOW
		);
		expect(await load()).toMatchObject({
			revision: 2,
			location: 'live',
			scenarioName: null,
			difficulty: null
		});
	});

	it('marks VATUSA as behind for a corrected place as for any other field', async () => {
		await seedGradesheet(db, { vatusaRecordId: 70_001, location: 'live' });
		const { values } = change();
		await saveCorrection(
			db,
			change({ values: { ...values, location: 'sweatbox' }, vatusaOwed: true }),
			NOW
		);
		expect(await load()).toMatchObject({ location: 'sweatbox', vatusaUpdateSince: NOW });
	});

	it('marks VATUSA as behind only when asked', async () => {
		await seedGradesheet(db, { vatusaRecordId: 70_001 });
		await saveCorrection(db, change({ vatusaOwed: true }), NOW);
		expect((await load()).vatusaUpdateSince).toEqual(NOW);

		// Already behind since earlier: that time stands.
		await saveCorrection(
			db,
			change({
				revision: 1,
				enrollment: { lessonPasses: {}, revision: 1 },
				vatusaOwed: true
			}),
			new Date('2026-11-12T14:00:00Z')
		);
		expect((await load()).vatusaUpdateSince).toEqual(NOW);
	});

	it('refuses, and writes nothing, when the request was changed since its passes were read', async () => {
		await seedGradesheet(db);
		await db.update(enrollmentsTable).set({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });
		// Another filing or a void moved the request on after the page read it.
		await db.update(enrollmentsTable).set({ revision: 1 });

		const result = await saveCorrection(db, change(), NOW);

		expect(result).toEqual({ saved: false });
		expect(await load()).toMatchObject({ revision: 0, correctedByCid: null });
		const request = await db.query.enrollmentsTable.findFirst();
		expect(request?.lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
		expect(request?.revision).toBe(1);
	});

	it('refuses, and writes no other lesson’s result, when a filing landed since with the same passes', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			result: 'passed',
			filedAt: new Date('2026-11-11T15:00:00Z')
		});
		// The filing moved the request on a revision and left its passes as the correction has them.
		await db.update(enrollmentsTable).set({ lessonPasses: {}, revision: 1 });

		const result = await saveCorrection(db, change({ results: { 'sheet-2': 'neutral' } }), NOW);

		expect(result).toEqual({ saved: false });
		expect(await load()).toMatchObject({ revision: 0, correctedByCid: null, result: 'passed' });
		expect((await load('sheet-2')).result).toBe('passed');
		expect((await db.query.enrollmentsTable.findFirst())?.revision).toBe(1);
	});

	it('marks VATUSA as behind on another lesson whose result changes, where VATUSA holds its record', async () => {
		await seedGradesheet(db);
		const later = (id: string, hour: number, over = {}) =>
			seedGradesheet(db, {
				id,
				result: 'passed',
				filedAt: new Date(`2026-11-11T${hour}:00:00Z`),
				...over
			});
		await later('sheet-2', 15, { vatusaRecordId: 70_002 });
		await later('sheet-3', 16);
		await later('sheet-4', 17, { vatusaRecordId: 70_004, vatusaMissingAt: NOW });
		await later('sheet-5', 18, { vatusaRecordId: 70_005 });
		const results = { 'sheet-2': 'neutral', 'sheet-3': 'neutral', 'sheet-4': 'neutral' } as const;

		await saveCorrection(db, change({ results, vatusaLive: true }), NOW);

		expect(await load('sheet-2')).toMatchObject({ result: 'neutral', vatusaUpdateSince: NOW });
		// Not filed yet: the filing job sends it as it now is. Gone from VATUSA: never sent again.
		expect(await load('sheet-3')).toMatchObject({ result: 'neutral', vatusaUpdateSince: null });
		expect(await load('sheet-4')).toMatchObject({ result: 'neutral', vatusaUpdateSince: null });
		// Its result didn't change.
		expect(await load('sheet-5')).toMatchObject({ result: 'passed', vatusaUpdateSince: null });
	});

	it('marks no other lesson’s record in test mode, where a change is ours only', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			result: 'passed',
			filedAt: new Date('2026-11-11T15:00:00Z'),
			vatusaRecordId: 70_002
		});
		await saveCorrection(db, change({ results: { 'sheet-2': 'neutral' } }), NOW);
		expect(await load('sheet-2')).toMatchObject({ result: 'neutral', vatusaUpdateSince: null });
	});

	it('moves the request’s revision on with the passes it saves', async () => {
		await seedGradesheet(db);
		await saveCorrection(db, change(), NOW);
		expect((await db.query.enrollmentsTable.findFirst())?.revision).toBe(1);
	});

	it('leaves the card move as it was', async () => {
		await seedGradesheet(db, { endsCourse: 'rating-exam' });
		await saveCorrection(db, change(), NOW);
		const sheet = await load();
		expect(sheet).toMatchObject({
			endsCourse: 'rating-exam',
			cardMovedAt: null,
			cardTestAt: null
		});
		expect(owesCardMove(sheet)).toBe(true);
		const rows = await db.select().from(gradesheetsTable).where(eq(gradesheetsTable.id, 'sheet-1'));
		expect(rows).toHaveLength(1);
	});
});
