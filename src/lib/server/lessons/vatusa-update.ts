/**
 * A corrected gradesheet on VATUSA: sending a correction to the record VATUSA
 * holds, at once when it is saved and again from the 10-minute job while it
 * fails. Writes a gradesheet's `vatusaUpdate…`, `vatusaMissingAt`,
 * `vatusaStill` and (for why a try failed) `vatusaMessage` columns; the step
 * that marks a record behind is `./corrections`'s, and `./rejudging`'s for a
 * lesson whose result another lesson's filing, correction or void changed.
 *
 * The record is **behind** from a correction, or from such a change of its
 * result, until VATUSA takes it (`vatusaUpdateSince`). Each try lists the student's records to find it:
 * missing there, the training admins are told once and nothing is filed
 * again; found, the whole record is sent (`updateTrainingRecord`). What VATUSA
 * can't take (back to the classroom, a cleared score) is saved here, and
 * the page says what VATUSA still shows (`vatusaStill`). A gradesheet not
 * filed yet is sent as it now is by the filing job, and a test, or any in
 * test mode (`CTRS_SUBMIT`), is ours only: neither is behind.
 *
 * The training admins are alerted once per gradesheet when VATUSA hasn't
 * taken a correction an hour after it was saved.
 */
import { and, asc, eq, isNotNull, isNull, lte, sql, type SQL } from 'drizzle-orm';
import {
	gradesheetsTable,
	shownLines,
	type Gradesheet,
	type VatusaStill
} from '$lib/db/schema/gradesheets';
import { gradesheetRecord } from '$lib/gradesheet-ctrs';
import { LOCATION_LABELS } from '$lib/lesson-setup';
import type { Database } from '$lib/server/db';
import { notify } from '$lib/server/notify';
import { listTrainingRecords, recordsSettings, updateTrainingRecord } from '../vatusa-records';
import type { RecordsEnv } from '../vatusa-records';
import { getGradesheet, gradesheetStudentNames } from './gradesheets';
import { recordMissingNotice, updateNotOnVatusaNotice } from './notices';
import { inTurn } from './turns';

/** How many corrections one run of the job sends. */
const SENDS_A_RUN = 10;

/** How long a correction may be behind before it needs a training admin. */
const BEHIND_ALERT_MS = 60 * 60_000;

/** How sending a correction came out. */
export type UpdateOutcome =
	/** VATUSA took it; `still` is what it couldn't take, as it still shows. */
	| { outcome: 'updated'; still: VatusaStill[] }
	/** VATUSA no longer holds the record: the training admins were told. */
	| { outcome: 'missing' }
	/** Not taken yet; `message` is why. */
	| { outcome: 'waiting'; message: string }
	/** Nothing owed: no such gradesheet, not behind, not on VATUSA, or test mode. */
	| { outcome: 'none' };

const LOCATION_CODES = ['classroom', 'live', 'sweatbox'] as const;

const behind = and(
	isNotNull(gradesheetsTable.vatusaUpdateSince),
	isNotNull(gradesheetsTable.vatusaRecordId),
	isNull(gradesheetsTable.vatusaMissingAt),
	isNull(gradesheetsTable.voidedAt)
)!;

/**
 * Send a gradesheet's correction to VATUSA: straight after it is saved, or
 * as the job does. Never throws for VATUSA's failures; a refusal or no
 * answer keeps it behind with the reason.
 */
export async function sendCorrection(
	db: Database,
	env: Partial<Env> | undefined,
	id: string,
	now: Date
): Promise<UpdateOutcome> {
	const sheet = await getGradesheet(db, id);
	if (
		!sheet ||
		sheet.vatusaRecordId === null ||
		sheet.vatusaUpdateSince === null ||
		sheet.vatusaMissingAt !== null ||
		sheet.voidedAt !== null ||
		recordsSettings(env as RecordsEnv).mode === 'test'
	) {
		return { outcome: 'none' };
	}
	const recordId = sheet.vatusaRecordId;
	// Kept only while no later correction has been saved: that one is owed in full.
	const thisRevision = and(
		eq(gradesheetsTable.id, sheet.id),
		eq(gradesheetsTable.revision, sheet.revision)
	)!;
	const keep = (values: Partial<Gradesheet>, while_: SQL = thisRevision) =>
		db.update(gradesheetsTable).set(values).where(while_);
	const waiting = async (message: string): Promise<UpdateOutcome> => {
		await db
			.update(gradesheetsTable)
			.set({ vatusaMessage: message })
			.where(eq(gradesheetsTable.id, sheet.id));
		return { outcome: 'waiting', message };
	};

	let held;
	try {
		held = (await listTrainingRecords(env as RecordsEnv, sheet.cid)).find((r) => r.id === recordId);
	} catch (error) {
		return waiting(error instanceof Error ? error.message : String(error));
	}

	if (!held) {
		const nameOf = await gradesheetStudentNames(db, [sheet]);
		if ((await notify(env, recordMissingNotice(sheet, nameOf(sheet)))) !== 'sent') {
			return waiting('The training admins could not be told that VATUSA has no record.');
		}
		await keep({ vatusaMissingAt: now, vatusaUpdateSince: null, vatusaMessage: null });
		return { outcome: 'missing' };
	}

	const answer = await updateTrainingRecord(
		env as RecordsEnv,
		held,
		gradesheetRecord(sheet).record
	);
	switch (answer.outcome) {
		case 'updated': {
			const still: VatusaStill[] = [];
			if (answer.unsupported.includes('location') && held.location !== null) {
				still.push({ field: 'location', shows: LOCATION_CODES[held.location] });
			}
			if (answer.unsupported.includes('score') && held.score !== null) {
				still.push({ field: 'score', shows: held.score });
			}
			await keep(
				{
					vatusaUpdateSince: null,
					vatusaMessage: null,
					vatusaStill: still.length > 0 ? still : null
				},
				await stillAsSent(db, sheet)
			);
			return { outcome: 'updated', still };
		}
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
 * A condition that holds while a gradesheet still says what was sent from
 * `sent`, its copy read before the send: the same revision, result and shown
 * lines (`shownLines()`). Another lesson's filing, correction or void can move
 * its result, or show one of its hidden lines, without moving its revision;
 * what VATUSA took is then the earlier text, and the record is owed again. A
 * change to hidden lines alone shows nothing new and still holds. Never true
 * once the shown lines have changed; otherwise it pins the lines as they are
 * now, so a change landing after this read is owed as well.
 */
export async function stillAsSent(db: Database, sent: Gradesheet): Promise<SQL> {
	const [row] = await db
		.select({
			lines: gradesheetsTable.lines,
			stored: sql<string>`cast(${gradesheetsTable.lines} as text)`
		})
		.from(gradesheetsTable)
		.where(eq(gradesheetsTable.id, sent.id));
	const shows = (lines: Gradesheet['lines']) => JSON.stringify(shownLines(lines));
	if (!row || shows(row.lines) !== shows(sent.lines)) return sql`0`;
	return and(
		eq(gradesheetsTable.id, sent.id),
		eq(gradesheetsTable.revision, sent.revision),
		eq(gradesheetsTable.result, sent.result),
		sql`${gradesheetsTable.lines} = ${row.stored}`
	)!;
}

/** What a run of the job did with the corrections owed. */
export type UpdatesRun = { updated: number; missing: number; waiting: number };

/**
 * The job's part: send the corrections VATUSA is behind on, at most ten a
 * run, each run starting where the last stopped (`inTurn()`).
 */
export async function sendOwedUpdates(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<UpdatesRun> {
	const run: UpdatesRun = { updated: 0, missing: 0, waiting: 0 };
	if (recordsSettings(env as RecordsEnv).mode === 'test') return run;
	const owed = await db
		.select({ id: gradesheetsTable.id })
		.from(gradesheetsTable)
		.where(behind)
		.orderBy(asc(gradesheetsTable.vatusaUpdateSince), asc(gradesheetsTable.id));
	for (const { id } of inTurn(owed, now, SENDS_A_RUN).slice(0, SENDS_A_RUN)) {
		const sent = await sendCorrection(db, env, id, now);
		if (sent.outcome === 'updated') run.updated++;
		else if (sent.outcome === 'missing') run.missing++;
		else if (sent.outcome === 'waiting') run.waiting++;
	}
	return run;
}

/**
 * The gradesheets whose correction VATUSA has not taken an hour after it was
 * saved, the longest behind first: what Health (`/admin`) lists and the alert
 * tells.
 */
export async function updatesNotOnVatusa(db: Database, now: Date): Promise<Gradesheet[]> {
	return db
		.select()
		.from(gradesheetsTable)
		.where(
			and(
				behind,
				lte(gradesheetsTable.vatusaUpdateSince, new Date(now.getTime() - BEHIND_ALERT_MS))
			)
		)
		.orderBy(asc(gradesheetsTable.vatusaUpdateSince), asc(gradesheetsTable.id));
}

/**
 * Alert the training admins to each correction in `updatesNotOnVatusa`, once
 * per gradesheet. One whose notice larry didn't take is left unmarked, so the
 * next run tries again. How many were told of.
 */
export async function alertUpdatesNotOnVatusa(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<number> {
	const due = (await updatesNotOnVatusa(db, now)).filter(
		(sheet) => sheet.vatusaUpdateAlertedAt === null
	);
	const nameOf = await gradesheetStudentNames(db, due);
	let alerted = 0;
	for (const sheet of due) {
		const notice = updateNotOnVatusaNotice(sheet, nameOf(sheet), sheet.vatusaMessage);
		if ((await notify(env, notice)) !== 'sent') continue;
		await db
			.update(gradesheetsTable)
			.set({ vatusaUpdateAlertedAt: now })
			.where(eq(gradesheetsTable.id, sheet.id));
		alerted++;
	}
	return alerted;
}

/** Where a correction stands with VATUSA, as the gradesheet's page tells staff. */
export type CorrectionState =
	| { state: 'current'; still: string[] }
	| { state: 'pending'; still: string[]; message: string | null }
	| { state: 'missing'; still: string[] };

/** What VATUSA still shows, in the page's words. */
function stillShown(sheet: Pick<Gradesheet, 'vatusaStill'>): string[] {
	return (sheet.vatusaStill ?? []).map((item) =>
		item.field === 'location'
			? `VATUSA still shows ${LOCATION_LABELS[item.shows]}.`
			: `VATUSA still shows a score of ${item.shows}.`
	);
}

export function vatusaCorrectionState(
	sheet: Pick<Gradesheet, 'vatusaUpdateSince' | 'vatusaMissingAt' | 'vatusaStill' | 'vatusaMessage'>
): CorrectionState {
	const still = stillShown(sheet);
	if (sheet.vatusaMissingAt !== null) return { state: 'missing', still };
	if (sheet.vatusaUpdateSince !== null) {
		return { state: 'pending', still, message: sheet.vatusaMessage };
	}
	return { state: 'current', still };
}
