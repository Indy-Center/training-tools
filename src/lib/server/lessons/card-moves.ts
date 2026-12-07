/**
 * The card's move for a gradesheet that ended its student's course at Finish
 * (decisions/0049, 0053): made when the gradesheet is saved, whether or not
 * VATUSA answered, and retried by the `gradesheet filing` job while Jira
 * refuses it. The only code that writes a gradesheet's `card…` columns. The
 * move itself is `completeTraining()`'s, dated the lesson's facility day.
 *
 * A move is **owed** while the gradesheet ended the course and it is neither
 * done, a test, stopped nor voided (a correction or void that takes away the
 * pass it waited on stops it). It is done once Jira takes it, or once the card is read as
 * no longer In Training (an admin moved it, or the request left), whoever
 * the card's teacher is by then. Test mode (`CTRS_SUBMIT`) moves nothing:
 * one saved in test mode (`savedAsTest`) is marked as a test and never moved
 * later, and the job moves nothing while in test mode, so one saved live
 * waits until the app is live again.
 *
 * A refusal keeps when Jira first refused and its latest message. One Jira
 * has refused for an hour while the card is still In Training is **refused**
 * (`cardMovesRefused`): Health (`/admin`) lists it, and the training admins
 * are alerted to it once.
 */
import { and, asc, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import { advancedTo } from '$lib/mark-training-complete';
import type { Database } from '$lib/server/db';
import { completeTraining, getEnrollment } from '$lib/server/enrollments';
import { toFacilityDate } from '$lib/server/jira/progress';
import { notify } from '$lib/server/notify';
import { getPeople } from '$lib/server/roster';
import { recordsSettings } from '../vatusa-records';
import { getGradesheet } from './gradesheets';
import { cardMoveRefusedNotice } from './notices';
import { inTurn } from './turns';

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
	sheet: Pick<
		Gradesheet,
		'endsCourse' | 'cardMovedAt' | 'cardTestAt' | 'cardStoppedAt' | 'voidedAt'
	>
): boolean {
	return (
		sheet.endsCourse !== null &&
		sheet.cardMovedAt === null &&
		sheet.cardTestAt === null &&
		sheet.cardStoppedAt === null &&
		sheet.voidedAt === null
	);
}

/**
 * The gradesheets of a request whose owed card move waits on a pass a
 * correction or void is about to take away (`lost`, by lesson plan): read
 * before it is saved, so a void's own gradesheet is still among them. A move
 * ends the course, so it waits on every lesson plan's pass, not only its own
 * gradesheet's: any pass lost stops every move the request still owes.
 */
export async function movesWaitingOn(
	db: Database,
	enrollmentId: string,
	lost: readonly string[]
): Promise<string[]> {
	if (lost.length === 0) return [];
	const waiting = await db
		.select({ id: gradesheetsTable.id })
		.from(gradesheetsTable)
		.where(and(owing, eq(gradesheetsTable.enrollmentId, enrollmentId)));
	return waiting.map(({ id }) => id);
}

/** Drop these gradesheets' moves, their pass lost: never retried, and off Health's list. */
export async function stopCardMoves(db: Database, ids: readonly string[], now: Date) {
	for (const id of ids) {
		await db
			.update(gradesheetsTable)
			.set({ cardStoppedAt: now })
			.where(and(eq(gradesheetsTable.id, id), isNull(gradesheetsTable.cardStoppedAt)));
	}
}

/**
 * Move the card for a gradesheet just saved: one saved in test mode is
 * marked as a test and moves nothing; otherwise try once, as the job does.
 * One saved live is left owed while the app is in test mode.
 */
export async function moveCardForGradesheet(
	db: Database,
	env: Partial<Env> | undefined,
	id: string,
	now: Date
): Promise<CardMove> {
	const sheet = await getGradesheet(db, id);
	if (!sheet || !owesCardMove(sheet)) return { outcome: 'none' };
	if (!sheet.savedAsTest && recordsSettings(env).mode === 'test') return { outcome: 'none' };
	return attempt(db, env, sheet, now);
}

/**
 * The job's part: try the moves owed, at most ten a run, each run starting
 * where the last stopped (`inTurn()`). Null when there was nothing to try,
 * and always in test mode.
 */
export async function moveOwedCards(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<CardMovesRun | null> {
	if (recordsSettings(env).mode === 'test') return null;
	const queue = await db
		.select()
		.from(gradesheetsTable)
		.where(owing)
		.orderBy(asc(gradesheetsTable.filedAt), asc(gradesheetsTable.id));
	const owed = inTurn(queue, now, MOVES_A_RUN).slice(0, MOVES_A_RUN);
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

/** How long Jira refuses a move before it needs a training admin. */
const REFUSED_ALERT_MS = 60 * 60_000;

/** A card move Jira has refused for an hour, as Health lists it and the alert tells it. */
export type RefusedCardMove = {
	sheet: Gradesheet;
	/** The card's key; null only for a request never filed on the board. */
	issueKey: string | null;
	student: { cid: string; name: string };
	/** The TRK column it is to move to. */
	to: string;
	/** When Jira first refused it. */
	since: Date;
	/** Jira's latest words. */
	message: string | null;
};

/**
 * The owed moves Jira has refused for an hour or more, whose card is still
 * read as In Training, oldest refusal first. One goes once the card moves,
 * is read as no longer In Training, or its gradesheet is voided.
 */
export async function cardMovesRefused(db: Database, now: Date): Promise<RefusedCardMove[]> {
	const refused = await db
		.select()
		.from(gradesheetsTable)
		.where(
			and(owing, lte(gradesheetsTable.cardRefusedAt, new Date(now.getTime() - REFUSED_ALERT_MS)))
		)
		.orderBy(asc(gradesheetsTable.cardRefusedAt), asc(gradesheetsTable.id));
	if (refused.length === 0) return [];

	const people = await getPeople(db);
	const moves: RefusedCardMove[] = [];
	for (const sheet of refused) {
		const request = await getEnrollment(db, sheet.enrollmentId);
		if (!request || request.status !== 'in-training') continue;
		moves.push({
			sheet,
			issueKey: request.jiraIssueKey,
			student: {
				cid: sheet.cid,
				name: people.get(sheet.cid)?.name ?? request.submittedName ?? sheet.cid
			},
			to: advancedTo(sheet.endsCourse),
			since: sheet.cardRefusedAt!,
			message: sheet.cardMessage
		});
	}
	return moves;
}

/**
 * Alert the training admins to each move in `cardMovesRefused`, once per
 * gradesheet, with Jira's message. One whose notice larry didn't take is
 * left unmarked, so the next run tries again. How many were told of.
 */
export async function alertCardMovesRefused(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<number> {
	const due = (await cardMovesRefused(db, now)).filter(({ sheet }) => sheet.cardAlertedAt === null);
	let alerted = 0;
	for (const move of due) {
		if ((await notify(env, cardMoveRefusedNotice(move))) !== 'sent') continue;
		await keep(db, move.sheet.id, { cardAlertedAt: now });
		alerted++;
	}
	return alerted;
}

const owing = and(
	isNotNull(gradesheetsTable.endsCourse),
	isNull(gradesheetsTable.cardMovedAt),
	isNull(gradesheetsTable.cardTestAt),
	isNull(gradesheetsTable.cardStoppedAt),
	isNull(gradesheetsTable.voidedAt)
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
	// Saved in test mode: marked, and never moved, whatever the mode is now.
	if (sheet.savedAsTest) {
		await keep(db, sheet.id, { cardTestAt: now });
		return { outcome: 'test' };
	}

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
