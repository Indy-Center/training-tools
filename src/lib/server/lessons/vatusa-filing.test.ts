import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { eq } from 'drizzle-orm';
import {
	gradesheetsTable,
	notObservedLine,
	type GradesheetLine,
	type MetEarlierLine,
	type StoredLine
} from '$lib/db/schema/gradesheets';
import { NOTES_LIMIT_BYTES, gradesheetRecord } from '$lib/gradesheet-ctrs';
import { routeFetch } from '$lib/testing/fetch';
import { fakeLarry } from '$lib/testing/larry';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { getGradesheet } from './gradesheets';
import {
	gradesheetsNotOnVatusa,
	runGradesheetFiling,
	sendGradesheet,
	sendUnfiledGradesheets
} from './vatusa-filing';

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
	vatusa = fakeVatusaRecords({}, { nextId: 70_001 });
	vi.stubGlobal('fetch', routeFetch(vatusa));
	await seedStudent(db, { request: { status: 'in-training' } });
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

	it('owes the delete again when it was voided, and read as never filed, while the send was in flight', async () => {
		await seedGradesheet(db);
		const inner = routeFetch(vatusa);
		vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
			// A void lands after the gradesheet was read, and its delete finds no record yet.
			await db
				.update(gradesheetsTable)
				.set({ voidedAt: SAVED, vatusaGoneAt: SAVED })
				.where(eq(gradesheetsTable.id, 'sheet-1'));
			return inner(...args);
		});

		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);

		const sheet = (await getGradesheet(db, 'sheet-1'))!;
		expect(sheet.vatusaRecordId).toBe(70_001);
		expect(sheet.vatusaGoneAt).toBeNull();
	});

	it('marks the record behind when it was corrected while the first send was in flight', async () => {
		await seedGradesheet(db);
		const inner = routeFetch(vatusa);
		vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
			// A correction lands after the gradesheet was read, before VATUSA answers.
			await db
				.update(gradesheetsTable)
				.set({ revision: 1, generalComments: 'Corrected.' })
				.where(eq(gradesheetsTable.id, 'sheet-1'));
			return inner(...args);
		});

		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);

		const sheet = (await getGradesheet(db, 'sheet-1'))!;
		expect(sheet.vatusaRecordId).toBe(70_001);
		expect(sheet.vatusaUpdateSince).toEqual(SAVED);
	});

	it('marks the record behind when another lesson changed its result while the first send was in flight', async () => {
		await seedGradesheet(db, { result: 'not-passed' });
		const inner = routeFetch(vatusa);
		vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
			// Another lesson's filing lands before VATUSA answers: the result moves, the revision stays.
			await db
				.update(gradesheetsTable)
				.set({ result: 'neutral' })
				.where(eq(gradesheetsTable.id, 'sheet-1'));
			return inner(...args);
		});

		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);

		expect(await getGradesheet(db, 'sheet-1')).toMatchObject({
			vatusaRecordId: 70_001,
			revision: 0,
			result: 'neutral',
			vatusaUpdateSince: SAVED
		});
	});

	it('does not mark a record behind when nothing changed during the send', async () => {
		await seedGradesheet(db);

		await sendGradesheet(db, LIVE, 'sheet-1', SAVED);

		expect((await getGradesheet(db, 'sheet-1'))!.vatusaUpdateSince).toBeNull();
	});

	describe('while another lesson’s change lands in flight', () => {
		const graded: GradesheetLine = {
			taskId: 'plan-x-gc-1-t1',
			number: '1.1',
			name: 'Issue a made-up clearance',
			required: true,
			mark: { position: 3, number: 3, label: 'Steady' },
			reason: null,
			comment: ''
		};
		const hidden: MetEarlierLine = {
			taskId: 'plan-x-gc-1-t2',
			number: '1.2',
			name: 'Read back a made-up route',
			required: true,
			mark: null,
			metBy: 'sheet-0'
		};

		/** File it while `lines` are written over its own, as another lesson's write does. */
		async function fileWhile(lines: StoredLine[] | null) {
			await seedGradesheet(db, { result: 'neutral', lines: [graded, hidden] });
			const inner = routeFetch(vatusa);
			vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
				if (lines) {
					await db
						.update(gradesheetsTable)
						.set({ lines })
						.where(eq(gradesheetsTable.id, 'sheet-1'));
				}
				return inner(...args);
			});
			await sendGradesheet(db, LIVE, 'sheet-1', SAVED);
			return (await getGradesheet(db, 'sheet-1'))!;
		}

		it('marks the record behind when a hidden line is shown and the result stays', async () => {
			expect(await fileWhile([graded, notObservedLine(hidden)])).toMatchObject({
				vatusaRecordId: 70_001,
				revision: 0,
				result: 'neutral',
				vatusaUpdateSince: SAVED
			});
		});

		it('does not mark it behind when its result and lines are as sent', async () => {
			const sheet = await fileWhile(null);
			expect(sheet.vatusaRecordId).toBe(70_001);
			expect(sheet.vatusaUpdateSince).toBeNull();
		});

		it('does not mark it behind when only a hidden line changed, showing nothing new', async () => {
			const sheet = await fileWhile([graded, { ...hidden, metBy: 'sheet-9' }]);
			expect(sheet.vatusaRecordId).toBe(70_001);
			expect(sheet.vatusaUpdateSince).toBeNull();
		});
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

	it('tries ten in a run, and the rest in the next', async () => {
		for (let n = 1; n <= 12; n++) {
			await seedGradesheet(db, {
				id: `sheet-${n}`,
				filedAt: new Date(SAVED.getTime() - n * 60_000)
			});
		}

		expect((await sendUnfiledGradesheets(db, LIVE, LATER))?.filed).toBe(10);
		expect((await sendUnfiledGradesheets(db, LIVE, LATER))?.filed).toBe(2);
		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toBeNull();
		expect(vatusa.sent('file')).toHaveLength(12);
	});

	it('gets to a newer gradesheet however many older ones VATUSA keeps refusing', async () => {
		// Eleven for a student VATUSA refuses every time, all saved before the one it would take.
		for (let n = 1; n <= 11; n++) {
			await seedGradesheet(db, {
				id: `stuck-${n}`,
				cid: '1000777',
				filedAt: new Date(SAVED.getTime() - n * 60_000)
			});
		}
		await seedGradesheet(db, { filedAt: SAVED });
		vatusa.answer('file', { refuse: 'Made-up refusal' }, '1000777');

		// Two runs of the cron, ten minutes apart: between them every gradesheet has its turn.
		await sendUnfiledGradesheets(db, LIVE, LATER);
		await sendUnfiledGradesheets(db, LIVE, new Date(LATER.getTime() + 10 * 60_000));

		expect((await standing('sheet-1')).id).not.toBeNull();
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

describe('alerting the training admins', () => {
	const HOUR = 60 * 60_000;
	/** An hour after the seeded gradesheet was saved (its `filedAt`), to the minute. */
	const SAVED_AT = new Date('2026-11-10T15:00:00Z');
	const AFTER_AN_HOUR = new Date(SAVED_AT.getTime() + HOUR);

	let larry: ReturnType<typeof fakeLarry>;
	const withLarry = () => ({ ...LIVE, LARRY: larry.binding }) as unknown as Partial<Env>;
	const alertedAt = async (id = 'sheet-1') => (await getGradesheet(db, id))!.vatusaAlertedAt;

	beforeEach(() => {
		larry = fakeLarry();
	});

	it('alerts once when a gradesheet is still unfiled an hour after it was saved', async () => {
		await seedGradesheet(db);
		vatusa.answer('file', { refuse: 'Made-up refusal' });

		// Ten minutes short of the hour: retried, nobody told.
		const before = new Date(AFTER_AN_HOUR.getTime() - 10 * 60_000);
		expect(await runGradesheetFiling(db, withLarry(), before)).toEqual({
			filed: 0,
			found: 0,
			tests: 0,
			waiting: 1,
			alerted: 0
		});
		expect(larry.channel).toEqual([]);

		expect((await runGradesheetFiling(db, withLarry(), AFTER_AN_HOUR))?.alerted).toBe(1);

		expect(larry.channel).toHaveLength(1);
		expect(larry.channel[0].channel).toBe('training-admin-alerts');
		expect(larry.notices()[0]).toMatchObject({
			title: 'Gradesheet not on VATUSA: Jo Rivera, X-GC-1',
			description: 'Not filed after an hour; retried every 10 minutes.',
			url: LINK,
			fields: [
				{ name: 'Student', value: 'Jo Rivera (1000100)' },
				{ name: 'Lesson plan', value: 'X-GC-1 Made-up lesson X-GC-1' },
				{ name: 'Lesson', value: 'November 10, 2026' },
				{ name: 'VATUSA said', value: 'Made-up refusal' }
			]
		});
		expect(await alertedAt()).toEqual(AFTER_AN_HOUR);

		// Still refused in the runs after: retried, and nobody told again.
		const next = new Date(AFTER_AN_HOUR.getTime() + 10 * 60_000);
		expect((await runGradesheetFiling(db, withLarry(), next))?.alerted).toBe(0);
		expect(larry.channel).toHaveLength(1);
	});

	it('tells nobody about a gradesheet the same run files', async () => {
		await seedGradesheet(db);

		expect(await runGradesheetFiling(db, withLarry(), AFTER_AN_HOUR)).toEqual({
			filed: 1,
			found: 0,
			tests: 0,
			waiting: 0,
			alerted: 0
		});
		expect(larry.calls).toEqual([]);
	});

	it('alerts at once for a gradesheet too long for VATUSA, and once', async () => {
		await seedGradesheet(db, {
			filedAt: SAVED,
			generalComments: 'a'.repeat(NOTES_LIMIT_BYTES + 1200)
		});
		const over = gradesheetRecord((await getGradesheet(db, 'sheet-1'))!).tooLongBy;

		expect(await runGradesheetFiling(db, withLarry(), LATER)).toEqual({
			filed: 0,
			found: 0,
			tests: 0,
			waiting: 0,
			alerted: 1
		});

		expect(vatusa.calls).toEqual([]);
		expect(larry.notices()[0]).toMatchObject({
			title: 'Gradesheet not on VATUSA: Jo Rivera, X-GC-1',
			description: `Too long for VATUSA by about ${over.toLocaleString('en-US')} characters. Shorten the comments, then it is filed.`,
			url: LINK,
			fields: [
				{ name: 'Student', value: 'Jo Rivera (1000100)' },
				{ name: 'Lesson plan', value: 'X-GC-1 Made-up lesson X-GC-1' },
				{ name: 'Lesson', value: 'November 10, 2026' }
			]
		});
		expect(over).toBeGreaterThan(1200);

		expect(await runGradesheetFiling(db, withLarry(), AFTER_AN_HOUR)).toBeNull();
		expect(larry.channel).toHaveLength(1);
	});

	it.each([
		[
			'larry refuses it',
			() => {
				larry.refuse('enqueue');
				return withLarry();
			}
		],
		['there is no larry', () => LIVE as Partial<Env>]
	])('tries the alert again next run when %s', async (_, without) => {
		await seedGradesheet(db);
		vatusa.answer('file', { refuse: 'Made-up refusal' });
		const down = without();

		expect((await runGradesheetFiling(db, down, AFTER_AN_HOUR))?.alerted).toBe(0);
		expect(await alertedAt()).toBeNull();

		larry = fakeLarry();
		const next = new Date(AFTER_AN_HOUR.getTime() + 10 * 60_000);
		expect((await runGradesheetFiling(db, withLarry(), next))?.alerted).toBe(1);
		expect(larry.channel).toHaveLength(1);
		expect(await alertedAt()).toEqual(next);
	});

	it('never alerts for a test, however old', async () => {
		await seedGradesheet(db, { savedAsTest: true });
		await sendGradesheet(db, TEST, 'sheet-1', SAVED);

		expect(await runGradesheetFiling(db, withLarry(), new Date(SAVED.getTime() + 5 * HOUR))).toBe(
			null
		);
		expect(larry.calls).toEqual([]);
	});

	it('lists what needs a training admin: unfiled for an hour or too long, oldest first', async () => {
		await seedGradesheet(db, { id: 'sheet-long', generalComments: 'a'.repeat(NOTES_LIMIT_BYTES) });
		await seedGradesheet(db, { id: 'sheet-old', filedAt: new Date(SAVED_AT.getTime() - HOUR) });
		await seedGradesheet(db, { id: 'sheet-new', filedAt: new Date(SAVED_AT.getTime() + 60_000) });
		await seedGradesheet(db, { id: 'sheet-filed', vatusaRecordId: 70_500 });
		await seedGradesheet(db, { id: 'sheet-test', vatusaTestAt: SAVED });
		await seedGradesheet(db, { id: 'sheet-never', vatusaMessage: null });
		await db
			.update(gradesheetsTable)
			.set({ vatusaMessage: 'Made-up refusal' })
			.where(eq(gradesheetsTable.id, 'sheet-old'));

		const rows = await gradesheetsNotOnVatusa(db, AFTER_AN_HOUR);

		expect(rows.map((row) => [row.sheet.id, row.why])).toEqual([
			['sheet-old', { is: 'unfiled', message: 'Made-up refusal' }],
			['sheet-long', { is: 'too-long', by: expect.any(Number) }],
			['sheet-never', { is: 'unfiled', message: null }]
		]);
	});
});

describe('test mode', () => {
	it('has VATUSA check it, files nothing, and marks it as a test', async () => {
		await seedGradesheet(db, { savedAsTest: true });

		expect(await sendGradesheet(db, TEST, 'sheet-1', SAVED)).toEqual({ outcome: 'test' });

		expect(vatusa.sent('file').map((call) => call.test)).toEqual([true]);
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
		expect(await standing()).toEqual({ id: null, test: SAVED, first: SAVED, message: null });
	});

	it('never sends a test later, even once live', async () => {
		await seedGradesheet(db, { savedAsTest: true });
		await sendGradesheet(db, TEST, 'sheet-1', SAVED);

		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toBeNull();
		expect((await sendGradesheet(db, LIVE, 'sheet-1', LATER)).outcome).toBe('test');

		expect(vatusa.calls).toHaveLength(1);
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
	});

	it('only checks one saved as a test whose check failed, once the app is live', async () => {
		await seedGradesheet(db, { savedAsTest: true });
		// Saved in test mode with no key set, so VATUSA never checked it.
		const noKey = { CTRS_SUBMIT: 'test' };
		expect((await sendGradesheet(db, noKey, 'sheet-1', SAVED)).outcome).toBe('waiting');

		expect(await sendUnfiledGradesheets(db, LIVE, LATER)).toEqual({
			filed: 0,
			found: 0,
			tests: 1,
			waiting: 0
		});

		// Never searched for, never sent for real.
		expect(vatusa.calls.map((call) => call.verb)).toEqual(['file']);
		expect(vatusa.sent('file').map((call) => call.test)).toEqual([true]);
		expect(vatusa.records(STUDENT.cid)).toEqual([]);
		expect((await standing()).test).toEqual(LATER);
	});

	it('holds one saved live while the app is in test mode, and files it once live', async () => {
		await seedGradesheet(db);

		expect((await sendGradesheet(db, TEST, 'sheet-1', SAVED)).outcome).toBe('waiting');
		expect(await sendUnfiledGradesheets(db, TEST, LATER)).toBeNull();
		expect(vatusa.calls).toEqual([]);
		expect((await standing()).test).toBeNull();

		expect((await sendUnfiledGradesheets(db, LIVE, LATER))?.filed).toBe(1);
		expect(vatusa.sent('file').map((call) => call.test)).toEqual([false]);
	});

	it('marks a gradesheet the job checks in test mode, and keeps a refusal waiting', async () => {
		await seedGradesheet(db, { savedAsTest: true });
		await seedGradesheet(db, {
			id: 'sheet-2',
			cid: '1000777',
			filedAt: SAVED,
			savedAsTest: true
		});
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
