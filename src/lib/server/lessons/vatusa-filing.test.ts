import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { NOTES_LIMIT_BYTES } from '$lib/gradesheet-ctrs';
import { routeFetch } from '$lib/testing/fetch';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { getGradesheet } from './gradesheets';
import { sendGradesheet, sendUnfiledGradesheets } from './vatusa-filing';

/**
 * Sending a saved gradesheet to VATUSA, and the job that tries again: on the
 * in-memory D1, with VATUSA's training records faked at `fetch`. Every person
 * and gradesheet is made up.
 */

const LIVE = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' };
const TEST = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'test' };
const SAVED = new Date('2026-11-10T16:05:00Z');
const LATER = new Date('2026-11-10T16:15:00Z');
const LINK = 'https://training.flyindycenter.com/gradesheets/sheet-1';

let db: Database;
let vatusa: ReturnType<typeof fakeVatusaRecords>;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vatusa = fakeVatusaRecords({}, { nextId: 70_001 });
	vi.stubGlobal('fetch', routeFetch(vatusa));
	await seedStudent(db, { request: { status: 'in-training' } });
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Where the gradesheet stands with VATUSA. */
async function standing(id = 'sheet-1') {
	const sheet = await getGradesheet(db, id);
	return {
		id: sheet!.vatusaRecordId,
		test: sheet!.vatusaTestAt,
		first: sheet!.vatusaFirstTriedAt,
		message: sheet!.vatusaMessage
	};
}

describe('sendGradesheet', () => {
	it('files the gradesheet in its teacher’s name and keeps VATUSA’s id', async () => {
		await seedGradesheet(db);

		expect(await sendGradesheet(db, LIVE, 'sheet-1', SAVED)).toEqual({
			outcome: 'filed',
			id: 70_001
		});

		const [call] = vatusa.sent('file');
		expect(vatusa.calls).toHaveLength(1);
		expect(call.cid).toBe(STUDENT.cid);
		expect(call.test).toBe(false);
		expect(call.form).toMatchObject({
			instructor_id: TEACHER.cid,
			session_date: '2026-11-10 15:00',
			position: 'ZID_GND',
			duration: '01:00',
			location: '0',
			ots_status: '0'
		});
		expect(call.form.notes).toContain(`<a href="${LINK}">${LINK}</a>`);
		expect(await standing()).toEqual({ id: 70_001, test: null, first: SAVED, message: null });
	});

	it('keeps what VATUSA said when it refuses, and the gradesheet stays unfiled', async () => {
		await seedGradesheet(db);
		vatusa.answer('file', { refuse: 'Made-up refusal', status: 400 });

		expect(await sendGradesheet(db, LIVE, 'sheet-1', SAVED)).toEqual({
			outcome: 'waiting',
			message: 'Made-up refusal'
		});
		expect(await standing()).toEqual({
			id: null,
			test: null,
			first: SAVED,
			message: 'Made-up refusal'
		});
	});

	it('takes a 200 that says error, or gives no id, as not filed', async () => {
		await seedGradesheet(db);
		vatusa.answer('file', { error: 'Made-up validation error' });
		expect(await sendGradesheet(db, LIVE, 'sheet-1', SAVED)).toEqual({
			outcome: 'waiting',
			message: 'Made-up validation error'
		});
		expect((await standing()).id).toBeNull();
	});

	it('never sends a gradesheet too long for VATUSA', async () => {
		await seedGradesheet(db, { generalComments: 'a'.repeat(NOTES_LIMIT_BYTES) });

		const result = await sendGradesheet(db, LIVE, 'sheet-1', SAVED);

		expect(result.outcome).toBe('too-long');
		expect(vatusa.calls).toEqual([]);
		expect(await standing()).toEqual({ id: null, test: null, first: null, message: null });
	});

	it('sends a gradesheet once, however often it is asked to', async () => {
		await seedGradesheet(db);
		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);
		expect((await sendGradesheet(db, LIVE, 'sheet-1', SAVED)).outcome).toBe('filed');
		expect(vatusa.sent('file')).toHaveLength(1);
		expect(vatusa.records(STUDENT.cid)).toHaveLength(1);
	});

	it('leaves a first send that is still under way alone', async () => {
		await seedGradesheet(db);
		vatusa.answer('file', 'down');
		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);

		// A second File of the same draft a moment later: the first counts.
		expect((await sendGradesheet(db, LIVE, 'sheet-1', SAVED)).outcome).toBe('waiting');
		expect(vatusa.sent('file')).toHaveLength(1);
	});
});

describe('the filing job', () => {
	it('files a refused gradesheet once VATUSA takes it, after finding no record of it', async () => {
		await seedGradesheet(db);
		vatusa.answer('file', { refuse: 'Made-up refusal' });
		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);
		// VATUSA as it is once it takes filings again.
		vatusa = fakeVatusaRecords({}, { nextId: 70_001 });
		vi.stubGlobal('fetch', routeFetch(vatusa));

		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toEqual({
			filed: 1,
			found: 0,
			tests: 0,
			waiting: 0
		});

		expect(vatusa.calls.map((call) => call.verb)).toEqual(['list', 'file']);
		expect(await standing()).toEqual({ id: 70_001, test: null, first: SAVED, message: null });
	});

	it('finds a gradesheet VATUSA filed without answering, and sends nothing', async () => {
		await seedGradesheet(db);
		// The network fails after VATUSA has saved it.
		const real = vatusa.fetch;
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			await real(input, init);
			throw new TypeError('fetch failed');
		});
		expect(await sendGradesheet(db, LIVE, 'sheet-1', SAVED)).toEqual({
			outcome: 'waiting',
			message: 'VATUSA did not answer.'
		});
		vi.stubGlobal('fetch', routeFetch(vatusa));

		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toEqual({
			filed: 0,
			found: 1,
			tests: 0,
			waiting: 0
		});

		expect(vatusa.sent('file')).toHaveLength(1);
		expect(vatusa.records(STUDENT.cid)).toHaveLength(1);
		expect(await standing()).toEqual({ id: 70_001, test: null, first: SAVED, message: null });
	});

	it('leaves a gradesheet waiting while the student’s records can’t be searched', async () => {
		await seedGradesheet(db);
		vatusa.answer('file', 'down');
		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);
		vatusa.answer('list', 500);

		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toEqual({
			filed: 0,
			found: 0,
			tests: 0,
			waiting: 1
		});

		expect(vatusa.sent('file')).toHaveLength(1);
		const now = await standing();
		expect(now.id).toBeNull();
		expect(now.first).toEqual(SAVED);
		expect(now.message).toBe('VATUSA training records: Internal error');
	});

	it('searches before sending a gradesheet that was never tried', async () => {
		await seedGradesheet(db);

		await sendUnfiledGradesheets(db, LIVE, LATER);

		expect(vatusa.calls.map((call) => call.verb)).toEqual(['list', 'file']);
		expect((await standing()).first).toEqual(LATER);
	});

	it('tries the oldest ten in a run, and the rest in the next', async () => {
		for (let n = 1; n <= 12; n++) {
			await seedGradesheet(db, {
				id: `sheet-${n}`,
				// Seeded newest first: the order is by when each was saved.
				filedAt: new Date(SAVED.getTime() - n * 60_000)
			});
		}

		expect((await sendUnfiledGradesheets(db, LIVE, LATER))?.filed).toBe(10);
		expect((await standing('sheet-1')).id).toBeNull();
		expect((await standing('sheet-2')).id).toBeNull();
		expect((await standing('sheet-12')).id).toBe(70_001);
		expect((await standing('sheet-3')).id).toBe(70_010);

		expect((await sendUnfiledGradesheets(db, LIVE, LATER))?.filed).toBe(2);
		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toBeNull();
		expect(vatusa.sent('file')).toHaveLength(12);
	});

	it('passes over a gradesheet too long for VATUSA without spending a try on it', async () => {
		await seedGradesheet(db, { generalComments: 'a'.repeat(NOTES_LIMIT_BYTES) });
		await seedGradesheet(db, { id: 'sheet-2', filedAt: SAVED });

		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toEqual({
			filed: 1,
			found: 0,
			tests: 0,
			waiting: 0
		});
		expect(vatusa.sent('file')).toHaveLength(1);
		expect((await standing('sheet-1')).id).toBeNull();
		expect((await standing('sheet-2')).id).toBe(70_001);
	});

	it('leaves a gradesheet whose send began under a minute ago', async () => {
		await seedGradesheet(db);
		vatusa.answer('file', 'down');
		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);

		expect(await sendUnfiledGradesheets(db, LIVE, new Date(SAVED.getTime() + 30_000))).toBeNull();
		expect(vatusa.sent('list')).toEqual([]);
	});
});

describe('test mode', () => {
	it('has VATUSA check it, files nothing, and marks it as a test', async () => {
		await seedGradesheet(db);

		expect(await sendGradesheet(db, TEST, 'sheet-1', SAVED)).toEqual({ outcome: 'test' });

		expect(vatusa.sent('file').map((call) => call.test)).toEqual([true]);
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
		expect(await standing()).toEqual({ id: null, test: SAVED, first: SAVED, message: null });
	});

	it('never sends a test later, even once live', async () => {
		await seedGradesheet(db);
		await sendGradesheet(db, TEST, 'sheet-1', SAVED);

		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toBeNull();
		expect((await sendGradesheet(db, LIVE, 'sheet-1', LATER)).outcome).toBe('test');

		expect(vatusa.calls).toHaveLength(1);
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
	});

	it('marks a gradesheet the job checks in test mode, and keeps a refusal waiting', async () => {
		await seedGradesheet(db);
		await seedGradesheet(db, { id: 'sheet-2', cid: '1000777', filedAt: SAVED });
		vatusa.answer('file', { refuse: 'Made-up refusal' }, '1000777');

		expect(await sendUnfiledGradesheets(db, TEST, LATER)).toEqual({
			filed: 0,
			found: 0,
			tests: 1,
			waiting: 1
		});
		expect((await standing('sheet-1')).test).toEqual(LATER);
		expect(await standing('sheet-2')).toEqual({
			id: null,
			test: null,
			first: LATER,
			message: 'Made-up refusal'
		});
	});
});
