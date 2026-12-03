/**
 * The 40% rule (decisions/0049, VATUSA DP002D 4.3.4.3(a)): a teacher who gave
 * more than 40% of a student's training for the rating may not examine them;
 * exactly 40% may. Where it can't be told, everyone but the assigned teacher
 * may.
 *
 * A teacher's share is their lesson time over everyone's, in the student's
 * VATUSA training records at any facility, on the rating's positions, since
 * the student's latest passed exam on the positions of the rating below (with
 * none, every record), exams left out. The positions are the rule's own, not
 * `positionTypeFor`'s, which knows one type per course.
 *
 * `trainingShares` and `examinerShare` are the rule as plain functions. The
 * read of a request's shares, live from VATUSA or else as the CTRS read-back
 * last saved them, is `readTrainingShares`.
 */
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { examinerSharesTable } from '$lib/db/schema/examiner-shares';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { OTS_NOT_PASSED, OTS_PASSED } from '$lib/ctrs';
import { isAssignedTo } from '$lib/teachers';
import type { CtrsRecord } from '$lib/server/ctrs-records';
import { voidedGradesheets } from '$lib/server/lessons/gradesheets';
import { listTrainingRecords, recordHoldsLink, type RecordsEnv } from '$lib/server/vatusa-records';

/** Over this share of the training, a teacher can't examine. */
export const MOST_PERCENT = 40;

/**
 * Each rating course's positions (the end of a record's `position`), and the
 * positions of the rating below, whose latest passed exam starts the count.
 */
const RATING_POSITIONS: Readonly<Record<string, { own: string[]; below: string[] }>> = {
	'S-GC': { own: ['DEL', 'GND'], below: [] },
	'A-LC': { own: ['TWR'], below: ['DEL', 'GND'] },
	'T-RC': { own: ['APP', 'DEP'], below: ['TWR'] },
	'E-RC': { own: ['CTR'], below: ['APP', 'DEP'] }
};

/**
 * Each teacher's lesson time for the rating, in seconds, by CID, and everyone's;
 * or `known: false` when it can't be told: a course with no rating's positions
 * (Custom Training among them), or no counted time.
 */
export type TrainingShares =
	{ known: true; totalSeconds: number; byTeacher: ReadonlyMap<string, number> } | { known: false };

export const CANT_TELL: TrainingShares = { known: false };

/** The type a record's position ends in, as `GND` for `XXX_N_GND`. */
function positionType(record: Pick<CtrsRecord, 'position'>): string {
	return record.position.slice(record.position.lastIndexOf('_') + 1).toUpperCase();
}

/** `HH:MM:SS` (or `HH:MM`) as seconds; null when it isn't one. */
function durationSeconds(duration: string | null): number | null {
	const match = duration?.trim().match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
	if (!match) return null;
	return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
}

/**
 * Each teacher's share of a student's training for a course's rating, from
 * the student's VATUSA records. `leaveOut` drops records that count for
 * nothing (a voided gradesheet's, until VATUSA has deleted it).
 */
export function trainingShares(
	course: string,
	records: readonly CtrsRecord[],
	options: { leaveOut?: (record: CtrsRecord) => boolean } = {}
): TrainingShares {
	const positions = RATING_POSITIONS[course];
	if (!positions) return CANT_TELL;
	const kept = options.leaveOut ? records.filter((r) => !options.leaveOut!(r)) : records;

	// `YYYY-MM-DD HH:MM:SS` sorts as it reads.
	let since: string | null = null;
	for (const record of kept) {
		if (record.otsStatus !== OTS_PASSED) continue;
		if (!positions.below.includes(positionType(record))) continue;
		if (since === null || record.sessionDate > since) since = record.sessionDate;
	}

	const byTeacher = new Map<string, number>();
	let totalSeconds = 0;
	for (const record of kept) {
		if (record.otsStatus === OTS_PASSED || record.otsStatus === OTS_NOT_PASSED) continue;
		if (!positions.own.includes(positionType(record))) continue;
		if (since !== null && record.sessionDate <= since) continue;
		const seconds = durationSeconds(record.duration);
		if (record.instructorId === null || seconds === null || seconds <= 0) continue;
		const cid = String(record.instructorId);
		byTeacher.set(cid, (byTeacher.get(cid) ?? 0) + seconds);
		totalSeconds += seconds;
	}
	return totalSeconds > 0 ? { known: true, totalSeconds, byTeacher } : CANT_TELL;
}

/** Someone who may examine, or be named to. */
export type ShareTeacher = { cid: string; initials: string | null };

/**
 * Whether the 40% rule lets a teacher examine. `percent` is their share, null
 * when it can't be told; then only the assigned teacher (the card's `Teacher`
 * value, initials or CID) may not.
 */
export type ExaminerShare =
	| { may: true; percent: number | null }
	| { may: false; reason: 'over'; percent: number }
	| { may: false; reason: 'assigned-teacher' };

export function examinerShare(
	shares: TrainingShares,
	teacher: ShareTeacher,
	assignedTeacher: string | null
): ExaminerShare {
	if (!shares.known) {
		return isAssignedTo(assignedTeacher, teacher)
			? { may: false, reason: 'assigned-teacher' }
			: { may: true, percent: null };
	}
	const seconds = shares.byTeacher.get(teacher.cid) ?? 0;
	const percent = (seconds * 100) / shares.totalSeconds;
	// Compared in whole seconds, so exactly 40% is never over by rounding.
	if (seconds * 100 > shares.totalSeconds * MOST_PERCENT) {
		return { may: false, reason: 'over', percent };
	}
	return { may: true, percent };
}

/** One teacher's part of the training: their time, and their share of everyone's. */
export type TeacherShare = { cid: string; seconds: number; percent: number };

/** Each teacher's time and share, most first; no one when it can't be told. */
export function teacherShares(shares: TrainingShares): TeacherShare[] {
	if (!shares.known) return [];
	return [...shares.byTeacher]
		.map(([cid, seconds]) => ({ cid, seconds, percent: (seconds * 100) / shares.totalSeconds }))
		.sort((a, b) => b.seconds - a.seconds);
}

/** A share as the refusals say it: rounded, but "more than 40%" where that would read 40. */
export function shareText(percent: number): string {
	const rounded = Math.round(percent);
	if (percent > MOST_PERCENT && rounded <= MOST_PERCENT) return `more than ${MOST_PERCENT}%`;
	return `${rounded}%`;
}

/** Where a request's shares came from: VATUSA now, the read-back's copy, or neither. */
export type SharesRead = {
	shares: TrainingShares;
	from: 'live' | 'saved' | 'none';
	/** When the saved copy was read from VATUSA; null unless `from` is `saved`. */
	readAt: Date | null;
};

/** The request a share is read for. */
export type ShareRequest = { id: string; cid: string; course: string };

/**
 * A request's shares as the live checks read them: from VATUSA now (a read
 * with no answer in ten seconds fails, `listTrainingRecords`), else as the
 * CTRS read-back last saved them, else can't tell. A course the rule doesn't
 * count is can't tell without asking.
 */
export async function readTrainingShares(
	db: Database,
	env: RecordsEnv,
	request: ShareRequest
): Promise<SharesRead> {
	if (!RATING_POSITIONS[request.course]) return { shares: CANT_TELL, from: 'none', readAt: null };
	try {
		const records = await listTrainingRecords(env, request.cid);
		return { shares: await sharesOf(db, request, records), from: 'live', readAt: null };
	} catch (err) {
		console.warn('[training-tools] training shares: VATUSA read failed', err);
	}
	return readSavedShares(db, request);
}

/**
 * A request's shares from records already read, less those of voided
 * gradesheets: known by the record id the gradesheet keeps, or by its link in
 * the record's notes before that id is kept.
 */
export async function sharesOf(
	db: Database,
	request: ShareRequest,
	records: readonly CtrsRecord[]
): Promise<TrainingShares> {
	const voided = await voidedGradesheets(db, request.cid);
	const ids = new Set(voided.flatMap((sheet) => sheet.vatusaRecordId ?? []));
	const links = voided.map((sheet) => gradesheetLink(sheet.id));
	return trainingShares(request.course, records, {
		leaveOut: (record) => ids.has(record.id) || links.some((link) => recordHoldsLink(record, link))
	});
}

/** The shares the CTRS read-back last saved for a request: `/teach`'s list reads these. */
export async function readSavedShares(
	db: Database,
	request: Pick<ShareRequest, 'id'>
): Promise<SharesRead> {
	const [row] = await db
		.select()
		.from(examinerSharesTable)
		.where(eq(examinerSharesTable.enrollmentId, request.id));
	if (!row) return { shares: CANT_TELL, from: 'none', readAt: null };
	return { shares: savedAsShares(row.seconds), from: 'saved', readAt: row.readAt };
}

/**
 * Every request's saved shares, by request id: for a list. The whole table, not
 * `IN (...)` over the requests (D1's 100-parameter limit); it holds only cards
 * at Rating Exam.
 */
export async function readAllSavedShares(db: Database): Promise<Map<string, TrainingShares>> {
	const rows = await db.select().from(examinerSharesTable);
	return new Map(rows.map((row) => [row.enrollmentId, savedAsShares(row.seconds)]));
}

/** Saved seconds by teacher as shares: can't tell when none were counted. */
function savedAsShares(seconds: Record<string, number>): TrainingShares {
	const byTeacher = new Map(Object.entries(seconds));
	const totalSeconds = [...byTeacher.values()].reduce((sum, s) => sum + s, 0);
	return totalSeconds > 0 ? { known: true, totalSeconds, byTeacher } : CANT_TELL;
}

/** Save a request's shares as read now, over any saved before. Can't tell saves none counted. */
export async function saveShares(
	db: Database,
	request: Pick<ShareRequest, 'id'>,
	shares: TrainingShares,
	now: Date
): Promise<void> {
	const seconds = shares.known ? Object.fromEntries(shares.byTeacher) : {};
	await db
		.insert(examinerSharesTable)
		.values({ enrollmentId: request.id, seconds, readAt: now })
		.onConflictDoUpdate({
			target: examinerSharesTable.enrollmentId,
			set: { seconds, readAt: now }
		});
}

/** Forget a request's saved shares: done when its card leaves Rating Exam. */
export async function forgetShares(db: Database, enrollmentId: string): Promise<void> {
	await db.delete(examinerSharesTable).where(eq(examinerSharesTable.enrollmentId, enrollmentId));
}
