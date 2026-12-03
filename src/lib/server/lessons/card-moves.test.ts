import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { routeFetch } from '$lib/testing/fetch';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { seedGradesheet, seedStudent } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { moveOwedCards } from './card-moves';
import { getGradesheet } from './gradesheets';
import { runGradesheetFiling } from './vatusa-filing';

/**
 * The card moves a gradesheet owes, retried by the `gradesheet filing` job:
 * on the in-memory D1, with TRK and VATUSA faked at `fetch`. Every person,
 * card and gradesheet is made up.
 */

const ENV = {
	...JIRA_ENV,
	VATUSA_API_KEY: 'made-up-key',
	CTRS_SUBMIT: 'live'
} as unknown as Partial<Env>;
const SAVED = new Date('2026-11-10T16:05:00Z');
const LATER = new Date('2026-11-10T16:15:00Z');
const LATEST = new Date('2026-11-10T16:25:00Z');

let db: Database;
let trk: ReturnType<typeof fakeBoard>;
let refusing: boolean;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	refusing = false;
	trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	trk.fail(
		(call) => refusing && call.rest === '/transitions' && call.method === 'POST',
		400,
		'Made-up workflow refusal'
	);
	const vatusa = fakeVatusaRecords({}, { nextId: 70_001 });
	vi.stubGlobal('fetch', routeFetch(vatusa, trk));
	await seedStudent(db, { request: { status: 'in-training' } });
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** A gradesheet that recommended its student for the rating exam, its move refused once. */
async function owed(overrides: Parameters<typeof seedGradesheet>[1] = {}) {
	await seedGradesheet(db, {
		endsCourse: 'rating-exam',
		vatusaRecordId: 70_000,
		cardRefusedAt: SAVED,
		cardMessage: 'An earlier refusal',
		...overrides
	});
}

const sheet = async () => (await getGradesheet(db, 'sheet-1'))!;

describe('moveOwedCards', () => {
	it('keeps trying while Jira refuses, keeping when it first did and its latest message, then moves it once Jira takes it', async () => {
		await owed();
		refusing = true;

		expect(await moveOwedCards(db, ENV, LATER)).toEqual({ moved: 0, settled: 0, refused: 1 });
		expect(await sheet()).toMatchObject({ cardMovedAt: null, cardRefusedAt: SAVED });
		expect((await sheet()).cardMessage).toContain('Made-up workflow refusal');
		expect(trk.moves()).toEqual([]);

		refusing = false;
		expect(await moveOwedCards(db, ENV, LATEST)).toEqual({ moved: 1, settled: 0, refused: 0 });
		expect(await sheet()).toMatchObject({ cardMovedAt: LATEST });
		expect(trk.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Rating Exam' })]);
		// Dated the lesson's facility day.
		expect(trk.writes('TRK-1')).toContainEqual({ [JIRA_FIELDS.trainingCompleted]: '2026-11-10' });

		// Nothing is owed now.
		expect(await moveOwedCards(db, ENV, LATEST)).toBeNull();
		expect(trk.moves()).toHaveLength(1);
	});

	it('moves nothing once the card is read as no longer In Training, and owes nothing after', async () => {
		await owed();
		// An admin moved the card on the board meanwhile; the sweep read it back.
		await db.update(enrollmentsTable).set({ status: 'rating-exam' });

		expect(await moveOwedCards(db, ENV, LATER)).toEqual({ moved: 0, settled: 1, refused: 0 });
		expect(await sheet()).toMatchObject({ cardMovedAt: LATER });
		expect(trk.calls).toEqual([]);
		expect(await moveOwedCards(db, ENV, LATEST)).toBeNull();
	});

	it('moves it all the same when the card’s teacher has changed', async () => {
		await owed();
		await db.update(enrollmentsTable).set({ teacher: 'XY' });

		expect(await moveOwedCards(db, ENV, LATER)).toEqual({ moved: 1, settled: 0, refused: 0 });
		expect(trk.moves()).toEqual([expect.objectContaining({ to: 'Rating Exam' })]);
	});

	it('moves a training complete to Audit', async () => {
		await owed({ endsCourse: 'certification-update' });
		await db
			.update(enrollmentsTable)
			.set({ course: 'A-GC' })
			.where(eq(enrollmentsTable.id, 'req-1'));

		expect(await moveOwedCards(db, ENV, LATER)).toEqual({ moved: 1, settled: 0, refused: 0 });
		expect(trk.moves()).toEqual([expect.objectContaining({ to: 'Audit' })]);
	});

	it('moves nothing in test mode', async () => {
		await owed();
		const test = { ...ENV, CTRS_SUBMIT: 'test' } as unknown as Partial<Env>;

		expect(await moveOwedCards(db, test, LATER)).toBeNull();
		expect(trk.calls).toEqual([]);
		expect(await sheet()).toMatchObject({ cardMovedAt: null });
	});

	it('tries none that ended nothing, was moved, or was a test', async () => {
		await seedGradesheet(db, { id: 'sheet-1', vatusaRecordId: 70_000 });
		await seedGradesheet(db, {
			id: 'sheet-2',
			vatusaRecordId: 70_001,
			endsCourse: 'rating-exam',
			cardMovedAt: SAVED
		});
		await seedGradesheet(db, {
			id: 'sheet-3',
			vatusaRecordId: 70_002,
			endsCourse: 'rating-exam',
			cardTestAt: SAVED
		});

		expect(await moveOwedCards(db, ENV, LATER)).toBeNull();
		expect(trk.calls).toEqual([]);
	});
});

describe('runGradesheetFiling', () => {
	it('retries the card moves owed, and counts them', async () => {
		await owed();
		expect(await runGradesheetFiling(db, ENV, LATER)).toEqual({
			filed: 0,
			found: 0,
			tests: 0,
			waiting: 0,
			alerted: 0,
			cards: { moved: 1, settled: 0, refused: 0 }
		});
		expect(trk.moves()).toHaveLength(1);
	});
});
