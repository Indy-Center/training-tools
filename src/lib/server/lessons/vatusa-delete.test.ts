import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { gradesheetsTable, type InsertGradesheet } from '$lib/db/schema/gradesheets';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { routeFetch } from '$lib/testing/fetch';
import { fakeLarry } from '$lib/testing/larry';
import { seedGradesheet, seedStudent, STUDENT } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { getGradesheet } from './gradesheets';
import {
	alertDeletesNotDone,
	deleteOwedRecords,
	deleteVoidedRecord,
	vatusaDeleteState
} from './vatusa-delete';
import { runGradesheetFiling, sendUnfiledGradesheets } from './vatusa-filing';

/**
 * Deleting a voided gradesheet's record from VATUSA, on the in-memory D1 with
 * VATUSA's training records faked at `fetch` (whose delete ignores test mode,
 * as VATUSA's does) and larry at its binding. Everything is made up.
 */

const LIVE = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' } as Partial<Env>;
const TEST = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'test' } as unknown as Partial<Env>;
const VOIDED = new Date('2026-11-12T12:00:00Z');
const HOUR = 60 * 60_000;
const RECORD = 70_001;

let db: Database;
let vatusa: ReturnType<typeof fakeVatusaRecords>;
let larry: ReturnType<typeof fakeLarry>;
const withLarry = (env: object = LIVE) => ({ ...env, LARRY: larry.binding }) as Partial<Env>;
const stored = async () => (await getGradesheet(db, 'sheet-1'))!;
const record = (over = {}) => ({
	id: RECORD,
	notes: `Taught. ${gradesheetLink('sheet-1')}`,
	...over
});

/** A voided gradesheet, filed on VATUSA as `RECORD` unless told otherwise. */
const voided = (over: Partial<InsertGradesheet> = {}) =>
	seedGradesheet(db, {
		vatusaRecordId: RECORD,
		voidedAt: VOIDED,
		voidedByCid: '1000900',
		voidWrongStudent: false,
		voidReason: 'Made-up reason',
		revision: 1,
		...over
	});

beforeEach(async () => {
	db = testDb();
	larry = fakeLarry();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vatusa = fakeVatusaRecords({ [STUDENT.cid]: [record()] }, { nextId: 80_000 });
	vi.stubGlobal('fetch', routeFetch(vatusa));
	await seedStudent(db, { request: { status: 'in-training' } });
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('deleteVoidedRecord', () => {
	it('deletes the record VATUSA holds and is then done', async () => {
		await voided();

		expect(await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).toEqual({ outcome: 'deleted' });

		expect(vatusa.sent('delete').map((call) => call.id)).toEqual([RECORD]);
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
		expect(await stored()).toMatchObject({ vatusaGoneAt: VOIDED, vatusaMessage: null });
		expect(vatusaDeleteState(await stored())).toEqual({ state: 'deleted' });
		// Done: nothing more is called for it.
		expect(await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).toEqual({ outcome: 'none' });
	});

	it('keeps it owed while VATUSA refuses or doesn’t answer, and the job deletes it once it does', async () => {
		await voided();
		vatusa.answer('delete', { refuse: 'Made-up refusal', status: 500 });

		expect(await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).toEqual({
			outcome: 'waiting',
			message: 'Made-up refusal'
		});
		expect(await stored()).toMatchObject({ vatusaGoneAt: null, vatusaMessage: 'Made-up refusal' });
		expect(vatusaDeleteState(await stored())).toEqual({
			state: 'deleting',
			message: 'Made-up refusal'
		});

		vatusa.answer('delete', 'down');
		expect((await deleteOwedRecords(db, LIVE, VOIDED))?.waiting).toBe(1);
		expect((await stored()).vatusaMessage).toBe('VATUSA did not answer.');

		vatusa = fakeVatusaRecords({ [STUDENT.cid]: [record()] });
		vi.stubGlobal('fetch', routeFetch(vatusa));
		expect(await deleteOwedRecords(db, LIVE, VOIDED)).toEqual({
			deleted: 1,
			gone: 0,
			waiting: 0
		});
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
		expect((await stored()).vatusaGoneAt).toEqual(VOIDED);
	});

	it('keeps it owed while VATUSA’s list can’t be read, and calls no delete', async () => {
		await voided();
		vatusa.answer('list', 500);

		const result = await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED);
		expect(result.outcome).toBe('waiting');
		expect(vatusa.sent('delete')).toEqual([]);
		expect((await stored()).vatusaGoneAt).toBeNull();
	});

	it('is done at once when VATUSA no longer holds the record: nothing is deleted', async () => {
		await voided({ vatusaRecordId: 99_999 });

		expect(await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).toEqual({ outcome: 'gone' });
		expect(vatusa.sent('delete')).toEqual([]);
		expect((await stored()).vatusaGoneAt).toEqual(VOIDED);
	});

	it('looks for one not filed yet by its link among the student’s records, and deletes it if found', async () => {
		await voided({ vatusaRecordId: null });

		expect(await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).toEqual({ outcome: 'deleted' });
		expect(vatusa.sent('list')).toHaveLength(1);
		expect(vatusa.sent('delete').map((call) => call.id)).toEqual([RECORD]);
		expect(vatusa.sent('file')).toEqual([]);
	});

	it('is done, and never filed, when an unfiled gradesheet has no record by its link', async () => {
		vatusa = fakeVatusaRecords({ [STUDENT.cid]: [record({ notes: 'Another lesson.' })] });
		vi.stubGlobal('fetch', routeFetch(vatusa));
		await voided({ vatusaRecordId: null });

		expect(await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).toEqual({ outcome: 'gone' });
		expect(vatusa.sent('delete')).toEqual([]);

		// And the filing job never files it, now or later.
		expect(await sendUnfiledGradesheets(db, LIVE, new Date(VOIDED.getTime() + HOUR))).toBeNull();
		expect(vatusa.sent('file')).toEqual([]);
	});

	it('waits while a try at filing it may still be under way, then deletes what that try filed', async () => {
		vatusa = fakeVatusaRecords({ [STUDENT.cid]: [] });
		vi.stubGlobal('fetch', routeFetch(vatusa));
		await voided({
			vatusaRecordId: null,
			vatusaFirstTriedAt: new Date(VOIDED.getTime() - 10_000),
			vatusaLastTriedAt: new Date(VOIDED.getTime() - 10_000)
		});

		// Nothing there yet, but the try began ten seconds ago: not done.
		expect((await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).outcome).toBe('waiting');
		expect((await stored()).vatusaGoneAt).toBeNull();

		// The try landed: VATUSA holds it, and the next run deletes it.
		vatusa = fakeVatusaRecords({ [STUDENT.cid]: [record()] });
		vi.stubGlobal('fetch', routeFetch(vatusa));
		expect((await deleteOwedRecords(db, LIVE, new Date(VOIDED.getTime() + 30_000)))?.deleted).toBe(
			1
		);
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
	});

	it('never calls VATUSA in test mode, and leaves the delete owed', async () => {
		await voided();

		expect(await deleteVoidedRecord(db, TEST, 'sheet-1', VOIDED)).toEqual({ outcome: 'none' });
		expect(await deleteOwedRecords(db, TEST, VOIDED)).toBeNull();
		expect(
			await alertDeletesNotDone(db, withLarry(TEST), new Date(VOIDED.getTime() + 2 * HOUR))
		).toBe(0);
		expect(vatusa.calls).toEqual([]);
		expect((await stored()).vatusaGoneAt).toBeNull();
	});

	it('shows no VATUSA state for a voided gradesheet that has no record', async () => {
		await voided({
			vatusaRecordId: null,
			vatusaMessage: 'Made-up filing refusal',
			vatusaGoneAt: VOIDED
		});
		expect(vatusaDeleteState(await stored())).toEqual({ state: 'none' });
		await db.update(gradesheetsTable).set({ vatusaGoneAt: null });
		expect(vatusaDeleteState(await stored())).toEqual({ state: 'none' });
	});

	it('has nothing to delete for a gradesheet VATUSA only checked, or one not voided', async () => {
		await voided({ vatusaRecordId: null, vatusaTestAt: VOIDED });
		expect(await deleteVoidedRecord(db, LIVE, 'sheet-1', VOIDED)).toEqual({ outcome: 'none' });
		expect(vatusaDeleteState(await stored())).toEqual({ state: 'none' });

		await seedGradesheet(db, { id: 'sheet-2', vatusaRecordId: RECORD });
		expect(await deleteVoidedRecord(db, LIVE, 'sheet-2', VOIDED)).toEqual({ outcome: 'none' });
		expect(await deleteVoidedRecord(db, LIVE, 'nope', VOIDED)).toEqual({ outcome: 'none' });
		expect(vatusa.calls).toEqual([]);
	});

	it('is kept as it is when VATUSA has no key', async () => {
		await voided();
		const result = await deleteVoidedRecord(db, { CTRS_SUBMIT: 'live' }, 'sheet-1', VOIDED);
		expect(result.outcome).toBe('waiting');
		expect((await stored()).vatusaGoneAt).toBeNull();
	});
});

describe('alertDeletesNotDone', () => {
	const later = new Date(VOIDED.getTime() + HOUR);

	it('tells the training admins once, an hour after the void, with VATUSA’s message', async () => {
		await voided({ vatusaMessage: 'Made-up refusal' });

		expect(await alertDeletesNotDone(db, withLarry(), new Date(later.getTime() - 1))).toBe(0);
		expect(await alertDeletesNotDone(db, withLarry(), later)).toBe(1);
		expect(larry.channel).toHaveLength(1);
		expect(larry.channel[0].channel).toBe('training-admin-alerts');
		expect(larry.notices()[0]).toMatchObject({
			title: expect.stringContaining('X-GC-1')
		});
		expect(JSON.stringify(larry.notices()[0])).toContain('Made-up refusal');
		expect((await stored()).vatusaDeleteAlertedAt).toEqual(later);

		expect(await alertDeletesNotDone(db, withLarry(), later)).toBe(0);
		expect(larry.channel).toHaveLength(1);
	});

	it('leaves it unmarked when larry doesn’t take the notice, so the next run tries again', async () => {
		await voided();
		larry.refuse('enqueue');
		expect(await alertDeletesNotDone(db, withLarry(), later)).toBe(0);
		expect((await stored()).vatusaDeleteAlertedAt).toBeNull();
	});

	it('says nothing of one done, or one VATUSA only checked', async () => {
		await voided({ vatusaGoneAt: VOIDED });
		await voided({ id: 'sheet-2', vatusaRecordId: null, vatusaTestAt: VOIDED });
		expect(await alertDeletesNotDone(db, withLarry(), later)).toBe(0);
	});
});

describe('the gradesheet filing job', () => {
	it('deletes the records voided gradesheets owe, and counts them', async () => {
		await voided();

		const run = await runGradesheetFiling(db, withLarry(), VOIDED);
		expect(run?.deletes).toEqual({ deleted: 1, gone: 0, waiting: 0, alerted: 0 });
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
		expect(await runGradesheetFiling(db, withLarry(), VOIDED)).toBeNull();
	});

	it('doesn’t file or retry a voided gradesheet', async () => {
		vatusa = fakeVatusaRecords({ [STUDENT.cid]: [] });
		vi.stubGlobal('fetch', routeFetch(vatusa));
		await voided({ vatusaRecordId: null, vatusaGoneAt: VOIDED });
		await db
			.update(gradesheetsTable)
			.set({ vatusaMessage: 'x' })
			.where(eq(gradesheetsTable.id, 'sheet-1'));

		expect(
			await runGradesheetFiling(db, withLarry(), new Date(VOIDED.getTime() + 3 * HOUR))
		).toBeNull();
		expect(vatusa.sent('file')).toEqual([]);
		expect(larry.channel).toEqual([]);
	});
});
