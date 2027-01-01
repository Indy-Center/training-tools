import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { routeFetch } from '$lib/testing/fetch';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { seedGradesheet, seedStudent } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { cardMovesRefused, moveOwedCards, movesWaitingOn, stopCardMoves } from './card-moves';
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

describe('a stopped move', () => {
	it('is never retried and is off the refused list', async () => {
		await owed();
		refusing = true;
		const hourOn = new Date(SAVED.getTime() + 60 * 60_000);
		expect(await cardMovesRefused(db, hourOn)).toHaveLength(1);

		await stopCardMoves(db, await movesWaitingOn(db, 'req-1', ['plan-x-gc-1']), LATER);

		expect((await sheet()).cardStoppedAt).toEqual(LATER);
		expect(await moveOwedCards(db, ENV, LATEST)).toBeNull();
		expect(trk.calls).toEqual([]);
		expect(await cardMovesRefused(db, hourOn)).toEqual([]);
	});
});

describe('movesWaitingOn', () => {
	it('is the request’s owed move when a pass on any lesson plan is lost, not only its own', async () => {
		// The move is owed by the gradesheet on X-GC-1; the pass lost is another plan’s.
		await owed();

		expect(await movesWaitingOn(db, 'req-1', ['plan-x-gc-2'])).toEqual(['sheet-1']);
	});

	it('is none when no pass is lost, or the move is another request’s', async () => {
		await owed();

		expect(await movesWaitingOn(db, 'req-1', [])).toEqual([]);
		expect(await movesWaitingOn(db, 'req-2', ['plan-x-gc-1'])).toEqual([]);
	});
});

describe('a gradesheet saved in test mode', () => {
	it('is marked a test by the job once live, and its card never moves', async () => {
		await owed({ savedAsTest: true, cardRefusedAt: null, cardMessage: null });

		await moveOwedCards(db, ENV, LATER);

		expect(trk.calls).toEqual([]);
		expect((await sheet()).cardTestAt).toEqual(LATER);
		expect(await moveOwedCards(db, ENV, LATEST)).toBeNull();
	});
});

describe('the moves a run takes', () => {
	it('gets to a newer move however many older ones Jira keeps refusing', async () => {
		// Eleven requests whose moves Jira refuses, saved before the one it would take.
		for (let n = 1; n <= 11; n++) {
			await seedStudent(db, {
				member: { cid: `20000${String(n).padStart(2, '0')}` },
				request: { id: `stuck-${n}`, jiraIssueKey: `TRK-9${n}`, status: 'in-training' }
			});
			await seedGradesheet(db, {
				id: `stuck-${n}`,
				enrollmentId: `stuck-${n}`,
				endsCourse: 'rating-exam',
				filedAt: new Date(SAVED.getTime() - n * 60_000)
			});
		}
		await owed({ filedAt: SAVED, cardRefusedAt: null, cardMessage: null });

		// Two runs of the cron, ten minutes apart: between them every move has its turn.
		await moveOwedCards(db, ENV, LATER);
		await moveOwedCards(db, ENV, LATEST);

		expect((await sheet()).cardMovedAt).not.toBeNull();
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
			cards: { moved: 1, settled: 0, refused: 0, alerted: 0 }
		});
		expect(trk.moves()).toHaveLength(1);
	});
});

describe('the hour’s alert', () => {
	/** An hour after Jira first refused the seeded move (`SAVED`). */
	const AN_HOUR_ON = new Date(SAVED.getTime() + 60 * 60_000);
	const CARD_LINK = 'https://training.flyindycenter.com/students/1000100/enrollments/TRK-1';

	let larry: ReturnType<typeof fakeLarry>;
	const withLarry = () => ({ ...ENV, LARRY: larry.binding }) as unknown as Partial<Env>;

	beforeEach(() => {
		larry = fakeLarry();
	});

	it('tells the training admins once, with Jira’s message, after an hour of refusal', async () => {
		await owed();
		refusing = true;

		// Ten minutes short of the hour: retried, nobody told.
		const before = new Date(AN_HOUR_ON.getTime() - 10 * 60_000);
		expect((await runGradesheetFiling(db, withLarry(), before))?.cards).toEqual({
			moved: 0,
			settled: 0,
			refused: 1,
			alerted: 0
		});
		expect(larry.channel).toEqual([]);

		expect((await runGradesheetFiling(db, withLarry(), AN_HOUR_ON))?.cards).toEqual({
			moved: 0,
			settled: 0,
			refused: 1,
			alerted: 1
		});
		expect(larry.channel).toHaveLength(1);
		expect(larry.channel[0].channel).toBe('training-admin-alerts');
		const [notice] = larry.notices();
		expect(notice).toMatchObject({
			title: 'Card move Jira refused: Jo Rivera, TRK-1',
			description: 'To Rating Exam, after X-GC-1; refused for an hour, retried every 10 minutes.',
			url: CARD_LINK,
			fields: [
				{ name: 'Student', value: 'Jo Rivera (1000100)' },
				{ name: 'Card', value: 'TRK-1' },
				{ name: 'Lesson plan', value: 'X-GC-1 Made-up lesson X-GC-1' },
				{ name: 'Lesson', value: 'November 10, 2026' },
				{ name: 'Jira said', value: expect.stringContaining('Made-up workflow refusal') }
			]
		});
		expect(await sheet()).toMatchObject({ cardAlertedAt: AN_HOUR_ON, cardMovedAt: null });

		// Still refused: tried again, nobody told twice.
		const next = new Date(AN_HOUR_ON.getTime() + 10 * 60_000);
		expect((await runGradesheetFiling(db, withLarry(), next))?.cards?.alerted).toBe(0);
		expect(larry.channel).toHaveLength(1);
	});

	it('tells nobody once an admin has moved the card meanwhile', async () => {
		await owed();
		await db.update(enrollmentsTable).set({ status: 'rating-exam' });

		expect((await runGradesheetFiling(db, withLarry(), AN_HOUR_ON))?.cards).toEqual({
			moved: 0,
			settled: 1,
			refused: 0,
			alerted: 0
		});
		expect(larry.channel).toEqual([]);
	});

	it('tries the alert again next run when larry refuses it', async () => {
		await owed();
		refusing = true;
		larry.refuse('enqueue');

		expect((await runGradesheetFiling(db, withLarry(), AN_HOUR_ON))?.cards?.alerted).toBe(0);
		expect((await sheet()).cardAlertedAt).toBeNull();

		larry = fakeLarry();
		const next = new Date(AN_HOUR_ON.getTime() + 10 * 60_000);
		expect((await runGradesheetFiling(db, withLarry(), next))?.cards?.alerted).toBe(1);
		expect(await sheet()).toMatchObject({ cardAlertedAt: next });
	});
});

describe('cardMovesRefused', () => {
	it('lists a move refused for an hour, oldest first, until the card is read as no longer In Training', async () => {
		await owed({ cardMessage: 'Made-up refusal' });
		const under = new Date(SAVED.getTime() + 59 * 60_000);
		const hour = new Date(SAVED.getTime() + 60 * 60_000);

		expect(await cardMovesRefused(db, under)).toEqual([]);
		expect(await cardMovesRefused(db, hour)).toEqual([
			{
				sheet: expect.objectContaining({ id: 'sheet-1', planCode: 'X-GC-1' }),
				issueKey: 'TRK-1',
				student: { cid: '1000100', name: 'Jo Rivera' },
				to: 'Rating Exam',
				since: SAVED,
				message: 'Made-up refusal'
			}
		]);

		// An admin moved the card on the board; the sweep read it back.
		await db.update(enrollmentsTable).set({ status: 'rating-exam' });
		expect(await cardMovesRefused(db, hour)).toEqual([]);
	});

	it('lists none moved, a test, or never refused', async () => {
		const at = new Date(SAVED.getTime() - 2 * 60 * 60_000);
		await owed({ id: 'sheet-1', cardMovedAt: SAVED, cardRefusedAt: at });
		await owed({ id: 'sheet-2', cardTestAt: SAVED, cardRefusedAt: at });
		await owed({ id: 'sheet-3', cardRefusedAt: null, cardMessage: null });
		expect(await cardMovesRefused(db, LATEST)).toEqual([]);
	});
});
