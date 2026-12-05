import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { owesCardMove } from './card-moves';
import { correctionAccess, gradesheetActions } from './corrections';
import {
	filedLessons,
	getGradesheet,
	gradesheetReader,
	lastLesson,
	namedLessons
} from './gradesheets';
import { gradesheetsNotOnVatusa } from './vatusa-filing';
import { sendCorrection, sendOwedUpdates } from './vatusa-update';
import { VOID_NOT_ADMIN, checkVoid, saveVoid, voidAccess } from './voiding';

/**
 * Voiding a gradesheet: who may, what is asked, what saving it changes, and
 * how the passing, card-move and filing code treats a voided one. On the in-memory D1;
 * every person and lesson is made up.
 */

const ADMIN = '1000900';
const NOW = new Date('2026-11-12T12:00:00Z');
const asAdmin = () => testSession({ cid: ADMIN }, ['training:admin']);
const asTeacher = () => testSession({ cid: TEACHER.cid });
const load = async (id = 'sheet-1') => (await getGradesheet(db, id))!;
const voided = {
	voidedAt: NOW,
	voidedByCid: ADMIN,
	voidWrongStudent: false,
	voidReason: 'The connection dropped ten minutes in.'
};

let db: Database;

beforeEach(async () => {
	db = testDb();
	await seedStudent(db, { request: { status: 'in-training' } });
});

describe('voidAccess', () => {
	it('lets a training admin void, and refuses everyone else with a 403', () => {
		expect(voidAccess(asAdmin())).toEqual({ ok: true });
		expect(voidAccess(asTeacher())).toEqual({ ok: false, status: 403, message: VOID_NOT_ADMIN });
		expect(voidAccess(testSession({ cid: '1000800' }, ['training:students:manage']))).toEqual({
			ok: false,
			status: 403,
			message: VOID_NOT_ADMIN
		});
	});
});

describe('checkVoid', () => {
	it('needs what was wrong and why, both', () => {
		expect(checkVoid({ what: '', why: ' ' })).toEqual({
			ok: false,
			errors: { what: 'Choose one.', why: 'Say why.' }
		});
		expect(checkVoid({ what: 'other', why: '' })).toEqual({
			ok: false,
			errors: { why: 'Say why.' }
		});
		expect(checkVoid({ what: 'sideways', why: 'x' })).toEqual({
			ok: false,
			errors: { what: 'Choose one.' }
		});
	});

	it('reads the wrong student as its own kind, and trims the reason', () => {
		expect(checkVoid({ what: 'student', why: '  Wrong CID. ' })).toEqual({
			ok: true,
			wrongStudent: true,
			reason: 'Wrong CID.'
		});
		expect(checkVoid({ what: 'other', why: 'Did not happen' })).toEqual({
			ok: true,
			wrongStudent: false,
			reason: 'Did not happen'
		});
	});
});

describe('saveVoid', () => {
	const input = (over = {}) => ({
		id: 'sheet-1',
		revision: 0,
		byCid: ADMIN,
		wrongStudent: false,
		reason: 'Did not happen',
		lessonPasses: {},
		enrollmentRevision: 0,
		results: {},
		vatusaLive: false,
		...over
	});

	it('refuses, and writes no other lesson’s result, when a filing landed since with the same passes', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			result: 'neutral'
		});
		// The filing moved the request on a revision and left its passes as the void has them.
		await db.update(enrollmentsTable).set({ lessonPasses: {}, revision: 1 });

		const stale = await saveVoid(db, input({ results: { 'sheet-2': 'not-passed' } }), NOW);

		expect(stale).toEqual({ saved: false });
		expect(await load()).toMatchObject({ voidedAt: null, revision: 0 });
		expect((await load('sheet-2')).result).toBe('neutral');
		const request = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.id, 'req-1')
		});
		expect(request?.revision).toBe(1);
	});

	it('marks VATUSA as behind on another lesson whose result changes', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			result: 'neutral',
			vatusaRecordId: 70_002
		});

		await saveVoid(db, input({ results: { 'sheet-2': 'not-passed' }, vatusaLive: true }), NOW);

		expect(await load('sheet-2')).toMatchObject({
			result: 'not-passed',
			vatusaUpdateSince: NOW,
			revision: 0
		});
	});

	it('refuses a void whose passes were read before another write to the request, so a pass it would bring back is not brought back', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			lessonPlanId: 'plan-x-gc-2'
		});
		await db
			.update(enrollmentsTable)
			.set({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' }, revision: 3 });

		// The void was worked out at revision 2; the request has moved since.
		const stale = await saveVoid(db, input({ lessonPasses: {}, enrollmentRevision: 2 }), NOW);

		expect(stale).toEqual({ saved: false });
		expect((await load()).voidedAt).toBeNull();
		const request = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.id, 'req-1')
		});
		expect(request?.lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
		expect(request?.revision).toBe(3);
	});

	it('moves the request’s revision on with the passes it saves', async () => {
		await seedGradesheet(db);
		await saveVoid(db, input(), NOW);
		const request = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.id, 'req-1')
		});
		expect(request?.revision).toBe(1);
	});

	it('marks it voided with who, when and why, bumps its revision and leaves the card owed no move', async () => {
		await seedGradesheet(db, { endsCourse: 'rating-exam', vatusaUpdateSince: NOW });
		expect(await saveVoid(db, input(), NOW)).toEqual({ saved: true });

		const sheet = await load();
		expect(sheet).toMatchObject({
			voidedAt: NOW,
			voidedByCid: ADMIN,
			voidWrongStudent: false,
			voidReason: 'Did not happen',
			revision: 1,
			vatusaUpdateSince: null
		});
		expect(owesCardMove(sheet)).toBe(false);
	});

	it('saves the request’s recalculated passes and the other lessons’ results in the same step', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			result: 'neutral'
		});
		await db
			.update(enrollmentsTable)
			.set({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } })
			.where(eq(enrollmentsTable.id, 'req-1'));

		await saveVoid(
			db,
			input({ lessonPasses: { 'plan-x-gc-1': 'sheet-2' }, results: { 'sheet-2': 'passed' } }),
			NOW
		);

		expect((await load('sheet-2')).result).toBe('passed');
		const request = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.id, 'req-1')
		});
		expect(request?.lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-2' });
	});

	it('writes nothing when the gradesheet was changed, or voided, since it was opened', async () => {
		await seedGradesheet(db, { revision: 2 });
		await db
			.update(enrollmentsTable)
			.set({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } })
			.where(eq(enrollmentsTable.id, 'req-1'));

		expect(await saveVoid(db, input({ revision: 1, lessonPasses: {} }), NOW)).toEqual({
			saved: false
		});
		expect((await load()).voidedAt).toBeNull();
		const request = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.id, 'req-1')
		});
		expect(request?.lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });

		await db.update(gradesheetsTable).set(voided).where(eq(gradesheetsTable.id, 'sheet-1'));
		expect(await saveVoid(db, input({ revision: 2 }), NOW)).toEqual({ saved: false });
	});

	it('is not saved for a gradesheet that does not exist', async () => {
		expect(await saveVoid(db, input({ id: 'nope' }), NOW)).toEqual({ saved: false });
	});
});

describe('what a voided gradesheet is to the earlier seams', () => {
	it('can’t be corrected, by an admin or its teacher, and is a 404 for others as before', async () => {
		await seedGradesheet(db, voided);
		const sheet = await load();
		const refusal = { ok: false, status: 403, message: "A voided gradesheet can't be corrected." };
		expect(await correctionAccess(db, asAdmin(), sheet)).toEqual(refusal);
		expect(await correctionAccess(db, asTeacher(), sheet)).toEqual(refusal);
		expect(await correctionAccess(db, testSession({ cid: STUDENT.cid }), sheet)).toEqual({
			ok: false,
			status: 404
		});
	});

	it('offers an admin Void on a live gradesheet, and nobody Void or Correct on a voided one', async () => {
		await seedGradesheet(db);
		expect(await gradesheetActions(db, asAdmin(), await load())).toEqual({
			correct: '/gradesheets/sheet-1/correct',
			void: true,
			note: null
		});
		expect(await gradesheetActions(db, asTeacher(), await load())).toMatchObject({ void: false });

		await db.update(gradesheetsTable).set(voided);
		expect(await gradesheetActions(db, asAdmin(), await load())).toEqual({
			correct: null,
			void: false,
			note: null
		});
	});

	it('owes its card no move, even one that ended the course', async () => {
		await seedGradesheet(db, { endsCourse: 'certification-update' });
		expect(owesCardMove(await load())).toBe(true);
		await db.update(gradesheetsTable).set(voided);
		expect(owesCardMove(await load())).toBe(false);
	});

	it('is not an unfiled gradesheet on Health, however long it has waited', async () => {
		await seedGradesheet(db, voided);
		expect(await gradesheetsNotOnVatusa(db, new Date('2026-12-01T00:00:00Z'))).toEqual([]);
	});

	it('is sent no correction, even one VATUSA was behind on', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		await seedGradesheet(db, { ...voided, vatusaRecordId: 70_001, vatusaUpdateSince: NOW });
		const live = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' } as Partial<Env>;

		expect(await sendOwedUpdates(db, live, NOW)).toEqual({ updated: 0, missing: 0, waiting: 0 });
		expect(await sendCorrection(db, live, 'sheet-1', NOW)).toEqual({ outcome: 'none' });
		expect(fetch).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
	});

	it('counts for nothing in passing, but is still named for the timeline', async () => {
		await seedGradesheet(db, voided);
		await seedGradesheet(db, { id: 'sheet-2', voidWrongStudent: null });
		expect((await filedLessons(db, 'req-1')).map((l) => l.id)).toEqual(['sheet-2']);
		expect((await namedLessons(db, 'req-1')).map((l) => [l.id, l.voided])).toEqual([
			['sheet-1', { wrongStudent: false }],
			['sheet-2', null]
		]);
	});

	it('is no longer the last lesson', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			...voided
		});
		expect((await lastLesson(db, 'req-1'))?.id).toBe('sheet-1');
	});
});

describe('who reads a voided gradesheet', () => {
	it('still lets its student, its teacher and staff read it', async () => {
		await seedGradesheet(db, voided);
		const sheet = await load();
		expect(await gradesheetReader(db, testSession({ cid: STUDENT.cid }), sheet)).toEqual({
			own: true,
			staff: false
		});
		expect(await gradesheetReader(db, asAdmin(), sheet)).toMatchObject({ staff: true });
	});

	it('is a 404 for its student when it was filed for the wrong student, but not for staff', async () => {
		await seedGradesheet(db, { ...voided, voidWrongStudent: true });
		const sheet = await load();
		expect(await gradesheetReader(db, testSession({ cid: STUDENT.cid }), sheet)).toBeNull();
		expect(await gradesheetReader(db, asAdmin(), sheet)).toMatchObject({ staff: true });
	});

	it('is not voided-for-the-wrong-student when it is only voided', async () => {
		await seedGradesheet(db, { ...voided, voidWrongStudent: false });
		expect(
			await gradesheetReader(db, testSession({ cid: STUDENT.cid }), await load())
		).not.toBeNull();
	});
});
