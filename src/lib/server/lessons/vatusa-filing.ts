/**
 * A gradesheet on VATUSA: sending a saved one as a training record, and the
 * 10-minute job that tries again until it is there (decisions/0048, 0053).
 * The only code that writes a gradesheet's `vatusa…` columns. The record
 * itself is `$lib/gradesheet-ctrs`'s; the calls are `../vatusa-records`'s.
 *
 * A gradesheet is **on VATUSA** once it has VATUSA's record id, and a **test**
 * once VATUSA checked it in test mode (`CTRS_SUBMIT`): a test is never sent
 * later, even once live. One too long for VATUSA is never sent. Any other is
 * waiting, and is tried again with no end.
 */
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import { gradesheetLink, gradesheetRecord } from '$lib/gradesheet-ctrs';
import type { Database } from '$lib/server/db';
import { fileTrainingRecord, findRecordByLink, type RecordsEnv } from '../vatusa-records';
import { getGradesheet } from './gradesheets';

/** How many gradesheets one run of the job tries. */
const TRIES_A_RUN = 10;

/**
 * A try that began under this long ago may still be under way (a call to
 * VATUSA is given ten seconds), so nothing else tries that gradesheet.
 */
const TRY_UNDER_WAY_MS = 60_000;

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
 * The 10-minute job: try the gradesheets not on VATUSA, oldest saved first, at
 * most ten a run, with no end. Each is searched for first, by its link among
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
	for (const { id } of unfiled) {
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

const notOnVatusa = and(
	isNull(gradesheetsTable.vatusaRecordId),
	isNull(gradesheetsTable.vatusaTestAt)
)!;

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
	if (sheet.vatusaRecordId !== null) {
		return { tried: false, result: { outcome: 'filed', id: sheet.vatusaRecordId } };
	}
	if (sheet.vatusaTestAt !== null) return { tried: false, result: { outcome: 'test' } };

	const filing = gradesheetRecord(sheet);
	if (filing.tooLongBy > 0) {
		return { tried: false, result: { outcome: 'too-long', by: filing.tooLongBy } };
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

	if (search) {
		let record;
		try {
			record = await findRecordByLink(env, sheet.cid, gradesheetLink(sheet.id));
		} catch (error) {
			return waiting(error instanceof Error ? error.message : String(error));
		}
		if (record) {
			await keep({ vatusaRecordId: record.id, vatusaMessage: null });
			return { tried: true, found: true, result: { outcome: 'filed', id: record.id } };
		}
	}

	const answer = await fileTrainingRecord(
		env,
		filing.studentCid,
		filing.instructorCid,
		filing.record
	);
	switch (answer.outcome) {
		case 'filed':
			await keep({ vatusaRecordId: answer.id, vatusaMessage: null });
			return { tried: true, result: answer };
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
