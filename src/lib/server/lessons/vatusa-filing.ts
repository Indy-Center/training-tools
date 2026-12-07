/**
 * A gradesheet on VATUSA: sending a saved one as a training record, and the
 * 10-minute job that tries again until it is there (decisions/0048, 0053).
 * Writes a gradesheet's `vatusa…` columns, but for a correction's
 * (`./vatusa-update`, `./corrections`). The record
 * itself is `$lib/gradesheet-ctrs`'s; the calls are `../vatusa-records`'s.
 *
 * A gradesheet is **on VATUSA** once it has VATUSA's record id. One saved in
 * test mode (`CTRS_SUBMIT`, kept as `savedAsTest`) is only ever checked by
 * VATUSA, and is a **test** once that check passes: it is never sent for
 * real, even once live. One saved live waits while the app is in test mode. One too long for VATUSA is never sent. Any other is
 * waiting, and is tried again with no end.
 *
 * The training admins are alerted once per gradesheet: at once to one too
 * long, and to one still unfiled an hour after it was saved. Health (`/admin`)
 * lists the same gradesheets.
 *
 * A voided gradesheet is none of these: it is never filed, retried or listed,
 * and its record is deleted instead (`./vatusa-delete`).
 */
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import { gradesheetLink, gradesheetRecord } from '$lib/gradesheet-ctrs';
import type { Database } from '$lib/server/db';
import { notify } from '$lib/server/notify';
import {
	fileTrainingRecord,
	findRecordByLink,
	recordsSettings,
	type RecordsEnv
} from '../vatusa-records';
import { alertCardMovesRefused, moveOwedCards, type CardMovesRun } from './card-moves';
import { getGradesheet, gradesheetStudentNames } from './gradesheets';
import { notOnVatusaNotice, type NotOnVatusaReason } from './notices';
import { inTurn } from './turns';
import {
	alertDeletesNotDone,
	deleteOwedRecords,
	TRY_UNDER_WAY_MS,
	type DeletesRun
} from './vatusa-delete';
import {
	alertUpdatesNotOnVatusa,
	sendOwedUpdates,
	stillAsSent,
	type UpdatesRun
} from './vatusa-update';

/** How many gradesheets one run of the job tries. */
const TRIES_A_RUN = 10;

/** How sending a gradesheet came out. */
export type SendResult =
	/** On VATUSA, as record `id`: filed now or before, or found there by its link. */
	| { outcome: 'filed'; id: number }
	/** Checked by VATUSA in test mode, now or before: nothing filed, never sent later. */
	| { outcome: 'test' }
	/** Not sent: its notes are `by` bytes over VATUSA's limit. */
	| { outcome: 'too-long'; by: number }
	/** Not on VATUSA yet; `message` is why, as far as the latest try knows. */
	| { outcome: 'waiting'; message: string | null }
	/** No such gradesheet. */
	| { outcome: 'none' };

/**
 * Send a gradesheet straight after it is saved. It is sent without a search of
 * the student's records, since nothing has been sent before; asked again for
 * the same gradesheet (a second File of one draft), it sends nothing more and
 * the 10-minute job picks up whatever the first left.
 */
export async function sendGradesheet(
	db: Database,
	env: RecordsEnv,
	id: string,
	now: Date
): Promise<SendResult> {
	const sheet = await getGradesheet(db, id);
	if (!sheet) return { outcome: 'none' };
	return (await attempt(db, env, sheet, now, sheet.vatusaFirstTriedAt !== null)).result;
}

/** What a run of the job did; a gradesheet too long for VATUSA is in none of the counts. */
export type FilingRun = {
	/** Sent and filed. */
	filed: number;
	/** Found among the student's records by its link: nothing sent. */
	found: number;
	/** Checked in test mode and marked as a test. */
	tests: number;
	/** Still not there: refused, no answer, or the search failed. */
	waiting: number;
};

/**
 * The 10-minute job: try the gradesheets not on VATUSA, at most ten a run,
 * each run starting where the last stopped (`inTurn()`), with no end. Each
 * is searched for first, by its link among
 * the student's records, so one VATUSA filed without answering is never filed
 * twice: found, its id is kept and nothing is sent; while the search fails, it
 * waits. Null when there was nothing to try.
 */
export async function sendUnfiledGradesheets(
	db: Database,
	env: RecordsEnv,
	now: Date
): Promise<FilingRun | null> {
	const unfiled = await db
		.select({ id: gradesheetsTable.id })
		.from(gradesheetsTable)
		.where(and(notOnVatusa, notUnderWay(now)))
		.orderBy(asc(gradesheetsTable.filedAt), asc(gradesheetsTable.id));

	const run: FilingRun = { filed: 0, found: 0, tests: 0, waiting: 0 };
	let tries = 0;
	for (const { id } of inTurn(unfiled, now, TRIES_A_RUN)) {
		if (tries >= TRIES_A_RUN) break;
		const sheet = await getGradesheet(db, id);
		if (!sheet) continue;
		const { tried, result, found } = await attempt(db, env, sheet, now, true);
		if (!tried) continue;
		tries++;
		if (found) run.found++;
		else if (result.outcome === 'filed') run.filed++;
		else if (result.outcome === 'test') run.tests++;
		else run.waiting++;
	}
	return tries > 0 ? run : null;
}

/** Where a gradesheet stands with VATUSA, as its page tells staff. */
export type VatusaStanding =
	| { state: 'filed'; recordId: number }
	| { state: 'test' }
	| { state: 'too-long' }
	| { state: 'not-filed' };

export function vatusaStanding(sheet: Gradesheet): VatusaStanding {
	if (sheet.vatusaRecordId !== null) return { state: 'filed', recordId: sheet.vatusaRecordId };
	if (sheet.vatusaTestAt !== null) return { state: 'test' };
	return { state: gradesheetRecord(sheet).tooLongBy > 0 ? 'too-long' : 'not-filed' };
}

/** How long after it was saved an unfiled gradesheet needs a training admin. */
const UNFILED_ALERT_MS = 60 * 60_000;

/** A gradesheet not on VATUSA that needs a training admin, and why. */
export type NotOnVatusa = { sheet: Gradesheet; why: NotOnVatusaReason };

/**
 * The gradesheets not on VATUSA that need a training admin, oldest saved
 * first: one too long for VATUSA (at once), and one still unfiled an hour
 * after it was saved. What Health lists and the alert tells; one filed or
 * marked as a test is in neither.
 */
export async function gradesheetsNotOnVatusa(db: Database, now: Date): Promise<NotOnVatusa[]> {
	const unfiled = await db
		.select()
		.from(gradesheetsTable)
		.where(notOnVatusa)
		.orderBy(asc(gradesheetsTable.filedAt), asc(gradesheetsTable.id));

	return unfiled.flatMap((sheet): NotOnVatusa[] => {
		const by = gradesheetRecord(sheet).tooLongBy;
		if (by > 0) return [{ sheet, why: { is: 'too-long', by } }];
		if (now.getTime() - sheet.filedAt.getTime() < UNFILED_ALERT_MS) return [];
		return [{ sheet, why: { is: 'unfiled', message: sheet.vatusaMessage } }];
	});
}

export { gradesheetStudentNames };

/**
 * Alert the training admins to each gradesheet that needs one of them
 * (`gradesheetsNotOnVatusa`), once per gradesheet. One whose notice larry
 * didn't take is left unmarked, so the next run tries again. How many were
 * told of.
 */
export async function alertGradesheetsNotOnVatusa(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<number> {
	const due = (await gradesheetsNotOnVatusa(db, now)).filter(
		({ sheet }) => sheet.vatusaAlertedAt === null
	);
	const nameOf = await gradesheetStudentNames(
		db,
		due.map(({ sheet }) => sheet)
	);

	let alerted = 0;
	for (const { sheet, why } of due) {
		const outcome = await notify(env, notOnVatusaNotice(sheet, nameOf(sheet), why));
		if (outcome !== 'sent') continue;
		await db
			.update(gradesheetsTable)
			.set({ vatusaAlertedAt: now })
			.where(eq(gradesheetsTable.id, sheet.id));
		alerted++;
	}
	return alerted;
}

/**
 * The `gradesheet filing` job: try the gradesheets not on VATUSA
 * (`sendUnfiledGradesheets`), then alert the training admins to those that
 * need them, so one this run filed alerts nobody; then try the card moves
 * gradesheets owe (`./card-moves`), and alert the training admins to those
 * Jira has refused for an hour, likewise after; and last delete the records
 * voided gradesheets owe VATUSA (`./vatusa-delete`), alerting likewise. Null
 * when it did nothing.
 */
export async function runGradesheetFiling(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<
	| (FilingRun & {
			alerted: number;
			updates?: UpdatesRun & { alerted: number };
			cards?: CardMovesRun & { alerted: number };
			deletes?: DeletesRun & { alerted: number };
	  })
	| null
> {
	const run = await sendUnfiledGradesheets(db, env, now);
	const alerted = await alertGradesheetsNotOnVatusa(db, env, now);
	// The corrections VATUSA is behind on, then the alert for one behind an hour.
	const sent = await sendOwedUpdates(db, env, now);
	const updatesAlerted = await alertUpdatesNotOnVatusa(db, env, now);
	const updates =
		sent.updated + sent.missing + sent.waiting + updatesAlerted > 0
			? { ...sent, alerted: updatesAlerted }
			: null;
	// The card moves gradesheets owe, whether or not VATUSA has them.
	const moves = await moveOwedCards(db, env, now);
	const cardsAlerted = await alertCardMovesRefused(db, env, now);
	const cards =
		moves || cardsAlerted > 0
			? { ...(moves ?? { moved: 0, settled: 0, refused: 0 }), alerted: cardsAlerted }
			: null;
	// The records voided gradesheets owe VATUSA a delete of.
	const removed = await deleteOwedRecords(db, env, now);
	const deletesAlerted = await alertDeletesNotDone(db, env, now);
	const deletes =
		removed || deletesAlerted > 0
			? { ...(removed ?? { deleted: 0, gone: 0, waiting: 0 }), alerted: deletesAlerted }
			: null;
	if (!run && alerted === 0 && !updates && !cards && !deletes) return null;
	return {
		...(run ?? { filed: 0, found: 0, tests: 0, waiting: 0 }),
		alerted,
		...(updates ? { updates } : {}),
		...(cards ? { cards } : {}),
		...(deletes ? { deletes } : {})
	};
}

/** Not on VATUSA, and not voided: a voided gradesheet is never filed, retried or counted here. */
const notOnVatusa = and(
	isNull(gradesheetsTable.vatusaRecordId),
	isNull(gradesheetsTable.vatusaTestAt),
	isNull(gradesheetsTable.voidedAt)
)!;

/**
 * Written with a record id that has just landed. A gradesheet voided while
 * its filing was in flight may already have been read as never filed
 * (`vatusaGoneAt`); VATUSA holds the record after all, so the delete is owed
 * again (`./vatusa-delete`).
 */
const STILL_THERE = { vatusaGoneAt: null };

const notUnderWay = (now: Date) =>
	or(
		isNull(gradesheetsTable.vatusaLastTriedAt),
		lte(gradesheetsTable.vatusaLastTriedAt, new Date(now.getTime() - TRY_UNDER_WAY_MS))
	)!;

/**
 * One try at putting a gradesheet on VATUSA. `tried` is whether VATUSA was
 * called at all; `found` whether its record was found rather than sent.
 */
async function attempt(
	db: Database,
	env: RecordsEnv,
	sheet: Gradesheet,
	now: Date,
	search: boolean
): Promise<{ tried: boolean; found?: boolean; result: SendResult }> {
	if (sheet.voidedAt !== null) return { tried: false, result: { outcome: 'none' } };
	if (sheet.vatusaRecordId !== null) {
		return { tried: false, result: { outcome: 'filed', id: sheet.vatusaRecordId } };
	}
	if (sheet.vatusaTestAt !== null) return { tried: false, result: { outcome: 'test' } };

	const filing = gradesheetRecord(sheet);
	if (filing.tooLongBy > 0) {
		return { tried: false, result: { outcome: 'too-long', by: filing.tooLongBy } };
	}

	// The gradesheet's own mode, kept when it was saved. One saved live is not
	// sent while the app is in test mode: VATUSA would only check it, and it
	// would then count as a test for good.
	const mode = sheet.savedAsTest ? 'test' : 'live';
	if (mode === 'live' && recordsSettings(env).mode === 'test') {
		return { tried: false, result: { outcome: 'waiting', message: sheet.vatusaMessage } };
	}

	// Taken in one statement, so two tries at once can't both send it.
	const taken = await db
		.update(gradesheetsTable)
		.set({
			vatusaFirstTriedAt: sql`coalesce(${gradesheetsTable.vatusaFirstTriedAt}, ${now.getTime()})`,
			vatusaLastTriedAt: now
		})
		.where(and(eq(gradesheetsTable.id, sheet.id), notOnVatusa, notUnderWay(now)))
		.returning({ id: gradesheetsTable.id });
	if (taken.length === 0) {
		return { tried: false, result: { outcome: 'waiting', message: sheet.vatusaMessage } };
	}

	const keep = (values: Partial<Gradesheet>) =>
		db.update(gradesheetsTable).set(values).where(eq(gradesheetsTable.id, sheet.id));
	const waiting = async (message: string) => {
		await keep({ vatusaMessage: message });
		return { tried: true, result: { outcome: 'waiting', message } as const };
	};

	// A test was never filed, so there is nothing of it to find.
	if (search && mode === 'live') {
		let record;
		try {
			record = await findRecordByLink(env, sheet.cid, gradesheetLink(sheet.id));
		} catch (error) {
			return waiting(error instanceof Error ? error.message : String(error));
		}
		if (record) {
			// Filed before it was corrected: what VATUSA holds is the earlier text.
			await keep({
				vatusaRecordId: record.id,
				vatusaMessage: null,
				...STILL_THERE,
				...(sheet.revision > 0 ? { vatusaUpdateSince: now } : {})
			});
			return { tried: true, found: true, result: { outcome: 'filed', id: record.id } };
		}
	}

	const answer = await fileTrainingRecord(
		env,
		filing.studentCid,
		filing.instructorCid,
		filing.record,
		mode
	);
	switch (answer.outcome) {
		case 'filed': {
			// Corrected while it was in flight, or its result or shown lines changed
			// by another lesson's filing, correction or void: what VATUSA took is
			// the earlier text.
			const unchanged = await stillAsSent(db, sheet);
			await db
				.update(gradesheetsTable)
				.set({
					vatusaRecordId: answer.id,
					vatusaMessage: null,
					...STILL_THERE,
					vatusaUpdateSince: sql`case when ${unchanged} then ${gradesheetsTable.vatusaUpdateSince} else coalesce(${gradesheetsTable.vatusaUpdateSince}, ${now.getTime()}) end`
				})
				.where(eq(gradesheetsTable.id, sheet.id));
			return { tried: true, result: answer };
		}
		case 'test':
			await keep({ vatusaTestAt: now, vatusaMessage: null });
			return { tried: true, result: answer };
		case 'refused':
			return waiting(answer.message ?? `VATUSA answered ${answer.status}.`);
		case 'unreachable':
			return waiting('VATUSA did not answer.');
		case 'no-key':
			return waiting('VATUSA_API_KEY is not set.');
	}
}
