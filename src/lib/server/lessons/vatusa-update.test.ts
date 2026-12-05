import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	gradesheetsTable,
	notObservedLine,
	type GradesheetLine,
	type InsertGradesheet,
	type MetEarlierLine,
	type StoredLine
} from '$lib/db/schema/gradesheets';
import { routeFetch } from '$lib/testing/fetch';
import { fakeLarry } from '$lib/testing/larry';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { getGradesheet } from './gradesheets';
import {
	alertUpdatesNotOnVatusa,
	sendCorrection,
	sendOwedUpdates,
	vatusaCorrectionState
} from './vatusa-update';
import { runGradesheetFiling } from './vatusa-filing';

/**
 * Sending a corrected gradesheet to VATUSA, on the in-memory D1 with VATUSA's
 * training records faked at `fetch` and larry faked at its binding. Every
 * person and gradesheet is made up.
 */

const LIVE = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' };
const TEST = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'test' };
const CORRECTED = new Date('2026-11-12T12:00:00Z');
const HOUR = 60 * 60_000;
const RECORD = 70_001;
const scale = [1, 4].map((n) => ({ position: n, number: n, label: `P${n}`, description: '' }));

let db: Database;
let vatusa: ReturnType<typeof fakeVatusaRecords>;
let larry: ReturnType<typeof fakeLarry>;
const withLarry = (env: object = LIVE) => ({ ...env, LARRY: larry.binding }) as Partial<Env>;

/** A corrected gradesheet whose record VATUSA holds, behind since `CORRECTED`. */
async function corrected(over: Partial<InsertGradesheet> = {}) {
	await seedGradesheet(db, {
		scale,
		location: 'sweatbox',
		position: 'ZID_TWR',
		durationMinutes: 45,
		vatusaRecordId: RECORD,
		vatusaUpdateSince: CORRECTED,
		revision: 1,
		correctedByCid: TEACHER.cid,
		correctedAt: CORRECTED,
		...over
	});
}

const stored = async () => (await getGradesheet(db, 'sheet-1'))!;

beforeEach(async () => {
	db = testDb();
	larry = fakeLarry();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vatusa = fakeVatusaRecords(
		{
			[STUDENT.cid]: [
				{
					id: RECORD,
					location: 2,
					score: 2,
					notes: 'old',
					position: 'ZID_GND',
					duration: '01:00:00'
				}
			]
		},
		{ nextId: 80_000 }
	);
	vi.stubGlobal('fetch', routeFetch(vatusa));
	await seedStudent(db, { request: { status: 'in-training' } });
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('sendCorrection', () => {
	it('sends the whole body and date to the record it holds, and is then current', async () => {
		await corrected();

		expect(await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED)).toEqual({
			outcome: 'updated',
			still: []
		});

		const [call] = vatusa.sent('update');
		expect(call.id).toBe(RECORD);
		expect(call.form).toMatchObject({
			session_date: '2026-11-10 15:00',
			position: 'ZID_TWR',
			duration: '00:45',
			location: '2'
		});
		expect(call.form.notes).toContain('X-GC-1');
		expect(call.form.notes).not.toContain('old');
		expect(vatusa.sent('file')).toEqual([]);
		expect(await stored()).toMatchObject({ vatusaUpdateSince: null, vatusaStill: null });
		expect(vatusaCorrectionState(await stored())).toEqual({ state: 'current', still: [] });
	});

	it('saves what VATUSA can’t take here, and says what it still shows', async () => {
		// Back to the classroom, and every task not observed: no score.
		await corrected({
			location: 'classroom',
			lines: [
				{
					taskId: 't1',
					number: '1.1',
					name: 'Made-up task',
					required: true,
					mark: 'not-observed',
					reason: null,
					comment: ''
				}
			]
		});

		const result = await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED);

		expect(result).toEqual({
			outcome: 'updated',
			still: [
				{ field: 'location', shows: 'sweatbox' },
				{ field: 'score', shows: 2 }
			]
		});
		const [call] = vatusa.sent('update');
		expect(call.form).not.toHaveProperty('location');
		expect(call.form).not.toHaveProperty('score');
		expect((await stored()).vatusaUpdateSince).toBeNull();
		expect(vatusaCorrectionState(await stored()).still).toEqual([
			'VATUSA still shows Sweatbox.',
			'VATUSA still shows a score of 2.'
		]);
	});

	it('keeps it behind with VATUSA’s words when VATUSA refuses, and the job sends it again', async () => {
		await corrected();
		vatusa.answer('update', { refuse: 'Made-up refusal' });

		expect(await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED)).toEqual({
			outcome: 'waiting',
			message: 'Made-up refusal'
		});
		expect(await stored()).toMatchObject({
			vatusaUpdateSince: CORRECTED,
			vatusaMessage: 'Made-up refusal'
		});
		expect(vatusaCorrectionState(await stored())).toEqual({
			state: 'pending',
			still: [],
			message: 'Made-up refusal'
		});

		vatusa.answer('update', 'down');
		expect((await sendOwedUpdates(db, withLarry(), CORRECTED)).waiting).toBe(1);
		expect((await stored()).vatusaMessage).toBe('VATUSA did not answer.');
		expect((await stored()).vatusaUpdateSince).toEqual(CORRECTED);
	});

	it('waits, and sends nothing, while VATUSA’s list fails', async () => {
		await corrected();
		vatusa.answer('list', { refuse: 'Made-up list refusal' });

		const result = await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED);

		expect(result.outcome).toBe('waiting');
		expect(vatusa.sent('update')).toEqual([]);
		expect((await stored()).vatusaUpdateSince).toEqual(CORRECTED);
	});

	it('leaves a correction made after the one it sent still owed', async () => {
		await corrected();
		// Corrected again while the first was on its way.
		const records = routeFetch(vatusa);
		vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
			const response = await records(...args);
			if (String(args[0]).includes('/training/record/')) {
				await db
					.update(gradesheetsTable)
					.set({ revision: 2 })
					.where(eq(gradesheetsTable.id, 'sheet-1'));
			}
			return response;
		});

		await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED);

		expect(vatusa.sent('update')).toHaveLength(1);
		expect((await stored()).vatusaUpdateSince).toEqual(CORRECTED);
	});

	it('leaves it owed when another lesson changed its result while it was on its way', async () => {
		await corrected({ result: 'not-passed' });
		// Its revision stays: only the result moves, as another lesson's filing writes it.
		const records = routeFetch(vatusa);
		vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
			const response = await records(...args);
			if (String(args[0]).includes('/training/record/')) {
				await db
					.update(gradesheetsTable)
					.set({ result: 'neutral' })
					.where(eq(gradesheetsTable.id, 'sheet-1'));
			}
			return response;
		});

		await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED);

		expect(vatusa.sent('update')).toHaveLength(1);
		expect(await stored()).toMatchObject({ revision: 1, vatusaUpdateSince: CORRECTED });

		// The next try sends it as it now is, and VATUSA is current.
		vi.stubGlobal('fetch', records);
		await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED);
		expect(vatusa.sent('update')).toHaveLength(2);
		expect((await stored()).vatusaUpdateSince).toBeNull();
	});

	describe('while another lesson’s change lands on its way', () => {
		const graded: GradesheetLine = {
			taskId: 't1',
			number: '1.1',
			name: 'Made-up task',
			required: true,
			mark: { position: 4, number: 4, label: 'P4' },
			reason: null,
			comment: ''
		};
		const hidden: MetEarlierLine = {
			taskId: 't2',
			number: '1.2',
			name: 'Made-up earlier task',
			required: true,
			mark: null,
			metBy: 'sheet-0'
		};

		/** Send it while `lines` are written over its own, as another lesson's write does. */
		async function sendWhile(lines: StoredLine[] | null) {
			await corrected({ result: 'neutral', lines: [graded, hidden] });
			const records = routeFetch(vatusa);
			vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
				const response = await records(...args);
				if (lines && String(args[0]).includes('/training/record/')) {
					await db
						.update(gradesheetsTable)
						.set({ lines })
						.where(eq(gradesheetsTable.id, 'sheet-1'));
				}
				return response;
			});
			return sendCorrection(db, withLarry(), 'sheet-1', CORRECTED);
		}

		it('leaves it owed when a hidden line is shown and the result stays', async () => {
			await sendWhile([graded, notObservedLine(hidden)]);

			expect(vatusa.sent('update')).toHaveLength(1);
			expect(vatusa.sent('update')[0].form.notes).not.toContain('Made-up earlier task');
			expect(await stored()).toMatchObject({
				revision: 1,
				result: 'neutral',
				vatusaUpdateSince: CORRECTED
			});

			// The next try sends the shown line, and VATUSA is current.
			vi.stubGlobal('fetch', routeFetch(vatusa));
			await sendOwedUpdates(db, withLarry(), CORRECTED);
			expect(vatusa.sent('update')).toHaveLength(2);
			expect(vatusa.sent('update')[1].form.notes).toContain('Made-up earlier task');
			expect((await stored()).vatusaUpdateSince).toBeNull();
		});

		it('is current when its result and lines are as sent', async () => {
			await sendWhile(null);

			expect((await stored()).vatusaUpdateSince).toBeNull();
		});

		it('is current when only a hidden line changed, showing nothing new', async () => {
			await sendWhile([graded, { ...hidden, metBy: 'sheet-9' }]);

			expect((await stored()).vatusaUpdateSince).toBeNull();
		});
	});

	it('sends nothing for a gradesheet VATUSA has no record of yet, or that was a test', async () => {
		await corrected({ vatusaRecordId: null });
		expect(await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED)).toEqual({
			outcome: 'none'
		});
		expect(vatusa.calls).toEqual([]);
	});

	it('is ours only in test mode: VATUSA isn’t called', async () => {
		await corrected();
		expect(await sendCorrection(db, withLarry(TEST), 'sheet-1', CORRECTED)).toEqual({
			outcome: 'none'
		});
		expect(vatusa.calls).toEqual([]);
	});

	it('tells the training admins when VATUSA no longer holds the record, and files nothing', async () => {
		await corrected();
		vatusa = fakeVatusaRecords({ [STUDENT.cid]: [] });
		vi.stubGlobal('fetch', routeFetch(vatusa));

		expect(await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED)).toEqual({
			outcome: 'missing'
		});

		expect(larry.channel).toHaveLength(1);
		expect(larry.channel[0].channel).toBe('training-admin-alerts');
		expect(larry.notices()[0]).toMatchObject({
			title: 'Gradesheet record missing on VATUSA: Jo Rivera, X-GC-1',
			description:
				"Jo Rivera's gradesheet for X-GC-1 Made-up lesson X-GC-1 on November 10, 2026 was corrected here, but VATUSA no longer has its record. It wasn't filed again."
		});
		expect(vatusa.sent('file')).toEqual([]);
		expect(vatusa.sent('update')).toEqual([]);
		expect(await stored()).toMatchObject({
			vatusaMissingAt: CORRECTED,
			vatusaUpdateSince: null,
			vatusaRecordId: RECORD
		});
		expect(vatusaCorrectionState(await stored()).state).toBe('missing');

		// Not told twice, and never filed by the job.
		expect(
			await runGradesheetFiling(db, withLarry(), new Date(CORRECTED.getTime() + HOUR))
		).toBeNull();
		expect(larry.channel).toHaveLength(1);
		expect(vatusa.sent('file')).toEqual([]);
	});

	it('tries again when larry doesn’t take the missing-record notice', async () => {
		await corrected();
		vatusa = fakeVatusaRecords({ [STUDENT.cid]: [] });
		vi.stubGlobal('fetch', routeFetch(vatusa));
		larry.refuse('enqueue');

		expect((await sendCorrection(db, withLarry(), 'sheet-1', CORRECTED)).outcome).toBe('waiting');
		expect((await stored()).vatusaMissingAt).toBeNull();
		expect((await stored()).vatusaUpdateSince).toEqual(CORRECTED);
	});
});

describe('the job', () => {
	it('sends every owed update, oldest first, in its own run', async () => {
		await corrected();

		expect(await runGradesheetFiling(db, withLarry(), CORRECTED)).toEqual({
			filed: 0,
			found: 0,
			tests: 0,
			waiting: 0,
			alerted: 0,
			updates: { updated: 1, missing: 0, waiting: 0, alerted: 0 }
		});
		expect(vatusa.sent('update')).toHaveLength(1);
		expect(await runGradesheetFiling(db, withLarry(), CORRECTED)).toBeNull();
	});
});

describe('a correction made before the first filing took', () => {
	it('brings the record the filing job finds by its link up to date', async () => {
		const link = 'https://training.flyindycenter.com/gradesheets/sheet-1';
		vatusa = fakeVatusaRecords({
			[STUDENT.cid]: [{ id: RECORD, notes: `<a href="${link}">${link}</a> earlier text` }]
		});
		vi.stubGlobal('fetch', routeFetch(vatusa));
		await corrected({ vatusaRecordId: null, vatusaUpdateSince: null });

		const run = await runGradesheetFiling(db, withLarry(), CORRECTED);

		expect(run).toMatchObject({ found: 1, updates: { updated: 1 } });
		expect(vatusa.sent('file')).toEqual([]);
		expect(vatusa.sent('update')[0].form.notes).not.toContain('earlier text');
		expect(await stored()).toMatchObject({ vatusaRecordId: RECORD, vatusaUpdateSince: null });
	});

	it('leaves one never corrected alone', async () => {
		const link = 'https://training.flyindycenter.com/gradesheets/sheet-1';
		vatusa = fakeVatusaRecords({
			[STUDENT.cid]: [{ id: RECORD, notes: `<a href="${link}">${link}</a>` }]
		});
		vi.stubGlobal('fetch', routeFetch(vatusa));
		await corrected({ vatusaRecordId: null, vatusaUpdateSince: null, revision: 0 });

		await runGradesheetFiling(db, withLarry(), CORRECTED);

		expect(vatusa.sent('update')).toEqual([]);
	});
});

describe('alertUpdatesNotOnVatusa', () => {
	it('alerts once, an hour after it was first behind, with what VATUSA said', async () => {
		await corrected({ vatusaMessage: 'Made-up refusal' });
		const late = new Date(CORRECTED.getTime() + HOUR);

		expect(await alertUpdatesNotOnVatusa(db, withLarry(), new Date(late.getTime() - 60_000))).toBe(
			0
		);
		expect(await alertUpdatesNotOnVatusa(db, withLarry(), late)).toBe(1);

		expect(larry.notices()[0]).toMatchObject({
			title: 'Gradesheet correction not on VATUSA: Jo Rivera, X-GC-1',
			description: "VATUSA hasn't taken the correction after an hour; retried every 10 minutes.",
			fields: [
				{ name: 'Student', value: 'Jo Rivera (1000100)' },
				{ name: 'Lesson plan', value: 'X-GC-1 Made-up lesson X-GC-1' },
				{ name: 'Lesson', value: 'November 10, 2026' },
				{ name: 'VATUSA said', value: 'Made-up refusal' }
			]
		});
		expect((await stored()).vatusaUpdateAlertedAt).toEqual(late);
		expect(await alertUpdatesNotOnVatusa(db, withLarry(), new Date(late.getTime() + HOUR))).toBe(0);
	});

	it('tells nobody about one VATUSA has taken', async () => {
		await corrected({ vatusaUpdateSince: null });
		expect(
			await alertUpdatesNotOnVatusa(db, withLarry(), new Date(CORRECTED.getTime() + 5 * HOUR))
		).toBe(0);
		expect(larry.calls).toEqual([]);
	});
});
