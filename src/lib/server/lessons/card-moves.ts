/**
 * The card's move for a gradesheet that ended its student's course at Finish
 * (decisions/0049, 0053): made when the gradesheet is saved, whether or not
 * VATUSA answered, and retried by the `gradesheet filing` job while Jira
 * refuses it. The only code that writes a gradesheet's `card…` columns. The
 * move itself is `completeTraining()`'s, dated the lesson's facility day.
 *
 * A move is **owed** while the gradesheet ended the course and it is neither
 * done nor a test. It is done once Jira takes it, or once the card is read as
 * no longer In Training (an admin moved it, or the request left), whoever
 * the card's teacher is by then. Test mode (`CTRS_SUBMIT`) moves nothing:
 * one saved in test mode is marked as a test and never moved later, and the
 * job moves nothing while in test mode.
 *
 * A refusal keeps when Jira first refused and its latest message.
 */
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import type { Database } from '$lib/server/db';
import { completeTraining, getEnrollment } from '$lib/server/enrollments';
import { toFacilityDate } from '$lib/server/jira/progress';
import { getPeople } from '$lib/server/roster';
import { recordsSettings } from '../vatusa-records';
import { getGradesheet } from './gradesheets';

/** How many owed moves one run of the job tries. */
const MOVES_A_RUN = 10;

/** How moving a gradesheet's card came out. */
export type CardMove =
	/** Jira took the move. */
	| { outcome: 'moved' }
	/** The card was read as no longer In Training: nothing to move. */
	| { outcome: 'settled' }
	/** Test mode: nothing moved, and never will be. */
	| { outcome: 'test' }
	/** Not moved; `message` is why, in Jira's words where it gave any. */
	| { outcome: 'refused'; message: string }
	/** No such gradesheet, or it owes no move. */
	| { outcome: 'none' };

/** What a run of the job did with the owed moves. */
export type CardMovesRun = { moved: number; settled: number; refused: number };

/** Whether a gradesheet owes its card a move. */
export function owesCardMove(
	sheet: Pick<Gradesheet, 'endsCourse' | 'cardMovedAt' | 'cardTestAt'>
): boolean {
	return sheet.endsCourse !== null && sheet.cardMovedAt === null && sheet.cardTestAt === null;
}

/**
 * Move the card for a gradesheet just saved: in test mode, mark it as a
 * test and move nothing; otherwise try once, as the job does.
 */
export async function moveCardForGradesheet(
	db: Database,
	env: Partial<Env> | undefined,
	id: string,
	now: Date
): Promise<CardMove> {
	const sheet = await getGradesheet(db, id);
	if (!sheet || !owesCardMove(sheet)) return { outcome: 'none' };
	if (recordsSettings(env).mode === 'test') {
		await keep(db, sheet.id, { cardTestAt: now });
		return { outcome: 'test' };
	}
	return attempt(db, env, sheet, now);
}

/**
 * The job's part: try the moves owed, oldest saved first, at most ten a run.
 * Null when there was nothing to try, and always in test mode.
 */
export async function moveOwedCards(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<CardMovesRun | null> {
	if (recordsSettings(env).mode === 'test') return null;
	const owed = await db
		.select()
		.from(gradesheetsTable)
		.where(owing)
		.orderBy(asc(gradesheetsTable.filedAt), asc(gradesheetsTable.id))
		.limit(MOVES_A_RUN);
	if (owed.length === 0) return null;

	const run: CardMovesRun = { moved: 0, settled: 0, refused: 0 };
	for (const sheet of owed) {
		const move = await attempt(db, env, sheet, now);
		if (move.outcome === 'moved') run.moved++;
		else if (move.outcome === 'settled') run.settled++;
		else if (move.outcome === 'refused') run.refused++;
	}
	return run;
}

const owing = and(
	isNotNull(gradesheetsTable.endsCourse),
	isNull(gradesheetsTable.cardMovedAt),
	isNull(gradesheetsTable.cardTestAt)
)!;

const keep = (db: Database, id: string, values: Partial<Gradesheet>) =>
	db
		.update(gradesheetsTable)
		.set(values)
		.where(and(eq(gradesheetsTable.id, id), owing));

/** One try at the move: done if the card is no longer In Training, else asked of Jira. */
async function attempt(
	db: Database,
	env: Partial<Env> | undefined,
	sheet: Gradesheet,
	now: Date
): Promise<CardMove> {
	const to = sheet.endsCourse;
	if (to === null) return { outcome: 'none' };

	const request = await getEnrollment(db, sheet.enrollmentId);
	if (!request || request.status !== 'in-training') {
		await keep(db, sheet.id, { cardMovedAt: now, cardMessage: null });
		return { outcome: 'settled' };
	}

	const people = await getPeople(db);
	const result = await completeTraining(
		db,
		env,
		request,
		{ kind: 'gradesheet', name: people.get(sheet.teacherCid)?.name ?? sheet.teacherCid },
		{ to, on: toFacilityDate(sheet.startedAt), now }
	);
	if (result.ok) {
		await keep(db, sheet.id, { cardMovedAt: now, cardMessage: null });
		return { outcome: 'moved' };
	}

	const message = result.detail ?? result.message;
	console.error(`[training-tools] gradesheet ${sheet.id}: the card could not be moved`, message);
	await db
		.update(gradesheetsTable)
		.set({
			cardRefusedAt: sql`coalesce(${gradesheetsTable.cardRefusedAt}, ${now.getTime()})`,
			cardMessage: message
		})
		.where(and(eq(gradesheetsTable.id, sheet.id), owing));
	return { outcome: 'refused', message };
}
