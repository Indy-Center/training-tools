/**
 * A voided gradesheet's record on VATUSA: deleting it, at once when the
 * gradesheet is voided and again from the 10-minute job while that fails
 * (decisions/0048). Writes a gradesheet's `vatusaGoneAt`,
 * `vatusaDeleteAlertedAt` and (for why a try failed) `vatusaMessage`; the
 * step that voids is `./voiding`'s, and the calls are `../vatusa-records`'s.
 *
 * The delete is **owed** from the void until VATUSA is seen to hold no record
 * of the gradesheet (`vatusaGoneAt`). Each try lists the student's records
 * and looks for the record by its id, or when none is kept (not filed yet),
 * by the gradesheet's link: found, it is deleted; not found, it is already
 * gone or was never filed, and that is done. A try at filing it that began
 * under a minute ago may still land, so nothing is done until it has had that
 * long. A gradesheet VATUSA only checked in test mode has nothing there.
 *
 * VATUSA's delete ignores test mode (`CTRS_SUBMIT`), so in test mode nothing
 * here calls VATUSA at all: the delete stays owed until the app is live.
 *
 * The training admins are alerted once per gradesheet when the delete is
 * still owed an hour after the void.
 */
import { and, asc, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import type { Database } from '$lib/server/db';
import { notify } from '$lib/server/notify';
import {
	deleteTrainingRecord,
	listTrainingRecords,
	recordHoldsLink,
	recordsSettings,
	type RecordsEnv
} from '../vatusa-records';
import { getGradesheet, gradesheetStudentNames } from './gradesheets';
import { deleteNotDoneNotice } from './notices';
import { inTurn } from './turns';

/** How many owed deletes one run of the job tries. */
const DELETES_A_RUN = 10;

/** How long a voided gradesheet's delete may be owed before it needs a training admin. */
const OWED_ALERT_MS = 60 * 60_000;

/**
 * A try at filing that began under this long ago may still be under way (a
 * call to VATUSA is given ten seconds), so nothing else tries that
 * gradesheet, and a voided one is not yet taken as never filed.
 */
export const TRY_UNDER_WAY_MS = 60_000;

/** How deleting a voided gradesheet's record came out. */
export type DeleteOutcome =
	/** VATUSA's record was deleted now. */
	| { outcome: 'deleted' }
	/** VATUSA holds no record of it: already gone, or never filed. */
	| { outcome: 'gone' }
	/** Not done yet; `message` is why. */
	| { outcome: 'waiting'; message: string }
	/** Nothing owed: no such gradesheet, not voided, done, a test, or test mode. */
	| { outcome: 'none' };

/** What a run of the job did with the deletes owed. */
export type DeletesRun = { deleted: number; gone: number; waiting: number };

const owed = and(
	isNotNull(gradesheetsTable.voidedAt),
	isNull(gradesheetsTable.vatusaGoneAt),
	isNull(gradesheetsTable.vatusaTestAt)
)!;

/**
 * Delete a voided gradesheet's record from VATUSA: straight after it is
 * voided, or as the job does. Never throws for VATUSA's failures; a refusal
 * or no answer keeps the delete owed with the reason.
 */
export async function deleteVoidedRecord(
	db: Database,
	env: Partial<Env> | undefined,
	id: string,
	now: Date
): Promise<DeleteOutcome> {
	const sheet = await getGradesheet(db, id);
	if (
		!sheet ||
		sheet.voidedAt === null ||
		sheet.vatusaGoneAt !== null ||
		sheet.vatusaTestAt !== null ||
		recordsSettings(env as RecordsEnv).mode === 'test'
	) {
		return { outcome: 'none' };
	}
	const recordsEnv = env as RecordsEnv;
	const keep = (values: Partial<Gradesheet>) =>
		db.update(gradesheetsTable).set(values).where(eq(gradesheetsTable.id, sheet.id));
	const waiting = async (message: string): Promise<DeleteOutcome> => {
		await keep({ vatusaMessage: message });
		return { outcome: 'waiting', message };
	};

	let held;
	try {
		const link = gradesheetLink(sheet.id);
		held = (await listTrainingRecords(recordsEnv, sheet.cid)).find((record) =>
			sheet.vatusaRecordId !== null
				? record.id === sheet.vatusaRecordId
				: recordHoldsLink(record, link)
		);
	} catch (error) {
		return waiting(error instanceof Error ? error.message : String(error));
	}

	if (!held) {
		const tryingSince = sheet.vatusaLastTriedAt?.getTime() ?? null;
		if (
			sheet.vatusaRecordId === null &&
			tryingSince !== null &&
			now.getTime() - tryingSince < TRY_UNDER_WAY_MS
		) {
			return waiting('A try at filing it may still be under way.');
		}
		await keep({ vatusaGoneAt: now, vatusaMessage: null });
		return { outcome: 'gone' };
	}

	const answer = await deleteTrainingRecord(recordsEnv, held.id);
	switch (answer.outcome) {
		case 'deleted':
			await keep({ vatusaRecordId: held.id, vatusaGoneAt: now, vatusaMessage: null });
			return { outcome: 'deleted' };
		case 'refused':
			return waiting(answer.message ?? `VATUSA answered ${answer.status}.`);
		case 'unreachable':
			return waiting('VATUSA did not answer.');
		case 'no-key':
			return waiting('VATUSA_API_KEY is not set.');
		case 'test':
			return { outcome: 'none' };
	}
}

/**
 * The job's part: delete the records voided gradesheets owe, at most ten a
 * run, each run starting where the last stopped (`inTurn()`). Null when there was nothing to try, and always in
 * test mode.
 */
export async function deleteOwedRecords(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<DeletesRun | null> {
	if (recordsSettings(env as RecordsEnv).mode === 'test') return null;
	const queue = await db
		.select({ id: gradesheetsTable.id })
		.from(gradesheetsTable)
		.where(owed)
		.orderBy(asc(gradesheetsTable.voidedAt), asc(gradesheetsTable.id));
	const due = inTurn(queue, now, DELETES_A_RUN).slice(0, DELETES_A_RUN);
	if (due.length === 0) return null;

	const run: DeletesRun = { deleted: 0, gone: 0, waiting: 0 };
	for (const { id } of due) {
		const result = await deleteVoidedRecord(db, env, id, now);
		if (result.outcome === 'deleted') run.deleted++;
		else if (result.outcome === 'gone') run.gone++;
		else if (result.outcome === 'waiting') run.waiting++;
	}
	return run;
}

/**
 * The voided gradesheets whose delete is still owed an hour after the void,
 * oldest void first: what Health (`/admin`) lists and the alert tells. None
 * in test mode, where the delete can't be made.
 */
export async function deletesNotDone(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<Gradesheet[]> {
	if (recordsSettings(env as RecordsEnv).mode === 'test') return [];
	return db
		.select()
		.from(gradesheetsTable)
		.where(and(owed, lte(gradesheetsTable.voidedAt, new Date(now.getTime() - OWED_ALERT_MS))))
		.orderBy(asc(gradesheetsTable.voidedAt), asc(gradesheetsTable.id));
}

/**
 * Alert the training admins to each delete in `deletesNotDone`, once per
 * gradesheet, with VATUSA's message. One whose notice larry didn't take is
 * left unmarked, so the next run tries again. How many were told of.
 */
export async function alertDeletesNotDone(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<number> {
	const late = (await deletesNotDone(db, env, now)).filter(
		(sheet) => sheet.vatusaDeleteAlertedAt === null
	);
	const nameOf = await gradesheetStudentNames(db, late);
	let alerted = 0;
	for (const sheet of late) {
		const notice = deleteNotDoneNotice(sheet, nameOf(sheet), sheet.vatusaMessage);
		if ((await notify(env, notice)) !== 'sent') continue;
		await db
			.update(gradesheetsTable)
			.set({ vatusaDeleteAlertedAt: now })
			.where(eq(gradesheetsTable.id, sheet.id));
		alerted++;
	}
	return alerted;
}

/** Where a voided gradesheet's record stands with VATUSA, as its page tells staff. */
export type DeleteState =
	{ state: 'none' } | { state: 'deleted' } | { state: 'deleting'; message: string | null };

export function vatusaDeleteState(
	sheet: Pick<
		Gradesheet,
		'voidedAt' | 'vatusaGoneAt' | 'vatusaTestAt' | 'vatusaMessage' | 'vatusaRecordId'
	>
): DeleteState {
	// No record: nothing on VATUSA to show, and its filing message is no longer news.
	if (sheet.voidedAt === null || sheet.vatusaTestAt !== null || sheet.vatusaRecordId === null) {
		return { state: 'none' };
	}
	if (sheet.vatusaGoneAt !== null) return { state: 'deleted' };
	return { state: 'deleting', message: sheet.vatusaMessage };
}
