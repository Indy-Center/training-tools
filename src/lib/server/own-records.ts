/**
 * A student's own training records, for `/records` and `/records/[id]`: every
 * gradesheet of theirs, on any request, and Indy Center's CTRS records that
 * no gradesheet filed, newest first. VATUSA is read only through
 * `vatusa-records.ts`. A gradesheet's own record is shown as the gradesheet,
 * found by the id the gradesheet kept or by its link in the record's notes.
 */
import type { BadgeVariant } from '@indy-center/centerline-svelte';
import { FACILITY_ID } from '$lib/config';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import { isOpenToStudent } from '$lib/own-standing';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { examResultOf } from '$lib/ctrs';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { toFacilityDate } from '$lib/server/jira/progress';
import { getPeople } from '$lib/server/roster';
import { cleanCtrsNotes } from './ctrs-notes';
import { recordFacilityDay, type CtrsRecord } from './ctrs-records';
import { minutesOf } from './training-records';
import type { CacheOptions } from './vatusa-cache';
import { readTrainingRecords, recordHoldsLink, type RecordsEnv } from './vatusa-records';

export type OwnRecordRow = {
	/** `gradesheet:<id>` or `record:<id>`. */
	key: string;
	href: string;
	name: string;
	/** The facility day, `YYYY-MM-DD`, and the start as an ISO instant. */
	day: string;
	at: string;
	/** Never a CID: null when they are not a teacher on the roster. */
	teacher: string | null;
	position: string;
	minutes: number | null;
	result: { label: string; variant: BadgeVariant } | null;
};

export type OwnRecords = { rows: OwnRecordRow[]; vatusa: 'readable' | 'unreadable' };

export type OwnRecord = {
	id: number;
	name: string;
	day: string;
	at: string;
	teacher: string | null;
	position: string;
	minutes: number | null;
	result: OwnRecordRow['result'];
	/** VATUSA's notes, cleaned to the tags VATUSA keeps (`cleanCtrsNotes`); `''` for none. */
	notes: string;
};

const GRADESHEET_RESULT: Record<Gradesheet['result'], OwnRecordRow['result']> = {
	passed: { label: 'Passed', variant: 'green' },
	'not-passed': { label: 'Not passed', variant: 'orange' },
	neutral: null
};

const EXAM_RESULT: Record<number, OwnRecordRow['result']> = {
	1: { label: 'Exam passed', variant: 'green' },
	2: { label: 'Exam failed', variant: 'red' },
	3: { label: 'Recommended for exam', variant: 'purple' }
};

/** What the student sees a record of no lesson plan called. */
function recordName(record: CtrsRecord): string {
	if (examResultOf(record.otsStatus) !== null) return 'Rating exam';
	return record.location === 1 ? 'Network monitoring' : 'Extra training';
}

export type Sheet = Pick<Gradesheet, 'id' | 'vatusaRecordId'>;

/** Whether a gradesheet filed this record: by the id it kept, or its link in the notes. */
export function filedBy(record: CtrsRecord, sheets: readonly Sheet[]): boolean {
	return sheets.some(
		(sheet) =>
			sheet.vatusaRecordId === record.id || recordHoldsLink(record, gradesheetLink(sheet.id))
	);
}

/** The student's CTRS records of Indy Center that no gradesheet filed, or null when VATUSA can't be read. */
async function readUnfiled(
	env: RecordsEnv,
	cid: string,
	sheets: readonly Sheet[],
	options: CacheOptions
): Promise<CtrsRecord[] | null> {
	try {
		const records = await readTrainingRecords(env, cid, options);
		return records.filter((record) => record.facility === FACILITY_ID && !filedBy(record, sheets));
	} catch (error) {
		console.error('[training-tools] own training records: VATUSA could not be read', error);
		return null;
	}
}

/**
 * Whether the member has any Indy Center training record, for the Training
 * records links: a gradesheet of theirs (one filed for the wrong student is
 * not theirs to see), a request open to them, or an Indy Center CTRS record
 * on VATUSA that `/records` lists. VATUSA is asked, through the shared cache,
 * only when the first two don't settle it; when it can't be read, they decide
 * alone.
 */
export async function hasRecordsToShow(
	db: Database,
	env: RecordsEnv,
	cid: string,
	options: CacheOptions
): Promise<boolean> {
	const [sheets, requests] = await Promise.all([
		db
			.select({
				id: gradesheetsTable.id,
				vatusaRecordId: gradesheetsTable.vatusaRecordId,
				voidedAt: gradesheetsTable.voidedAt,
				wrong: gradesheetsTable.voidWrongStudent
			})
			.from(gradesheetsTable)
			.where(eq(gradesheetsTable.cid, cid)),
		db.select().from(enrollmentsTable).where(eq(enrollmentsTable.cid, cid))
	]);
	if (sheets.some((sheet) => !(sheet.voidedAt && sheet.wrong)) || requests.some(isOpenToStudent)) {
		return true;
	}
	const unfiled = await readUnfiled(env, cid, sheets, options);
	return unfiled !== null && unfiled.length > 0;
}

async function teacherNames(db: Database) {
	const [people, teachers] = await Promise.all([
		getPeople(db),
		db.select({ cid: teachersTable.cid }).from(teachersTable)
	]);
	const teacherCids = new Set(teachers.map((row) => row.cid));
	return (cid: string | number | null) =>
		cid !== null && teacherCids.has(String(cid)) ? (people.get(String(cid))?.name ?? null) : null;
}

const atOf = (record: CtrsRecord) =>
	`${record.sessionDate.slice(0, 10)}T${record.sessionDate.slice(11, 19) || '00:00:00'}Z`;

/**
 * Every gradesheet of the student (a voided one marked, one filed for the
 * wrong student left out, as its page is a 404 to them) and their Indy Center
 * CTRS records with no gradesheet, exams included, newest first. When VATUSA
 * can't be read: the gradesheets alone, and `vatusa` says so.
 */
export async function readOwnRecords(
	db: Database,
	env: RecordsEnv,
	cid: string,
	options: CacheOptions
): Promise<OwnRecords> {
	const sheets = await db.select().from(gradesheetsTable).where(eq(gradesheetsTable.cid, cid));
	const [unfiled, nameOf] = await Promise.all([
		readUnfiled(env, cid, sheets, options),
		teacherNames(db)
	]);
	const people = await getPeople(db);

	const lessons: OwnRecordRow[] = sheets
		.filter((sheet) => !(sheet.voidedAt && sheet.voidWrongStudent))
		.map((sheet) => ({
			key: `gradesheet:${sheet.id}`,
			href: `/gradesheets/${sheet.id}`,
			name: `${sheet.planCode} ${sheet.planTitle}`,
			day: toFacilityDate(sheet.startedAt),
			at: sheet.startedAt.toISOString(),
			teacher: people.get(sheet.teacherCid)?.name ?? null,
			position: sheet.position,
			minutes: sheet.durationMinutes,
			result: sheet.voidedAt
				? { label: 'Voided', variant: 'gray' as const }
				: GRADESHEET_RESULT[sheet.result]
		}));
	const others: OwnRecordRow[] = (unfiled ?? []).map((record) => ({
		key: `record:${record.id}`,
		href: `/records/${record.id}`,
		name: recordName(record),
		day: recordFacilityDay(record),
		at: atOf(record),
		teacher: nameOf(record.instructorId),
		position: record.position,
		minutes: minutesOf(record.duration),
		result: EXAM_RESULT[record.otsStatus] ?? null
	}));

	return {
		rows: [...lessons, ...others].sort(
			(a, b) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key)
		),
		vatusa: unfiled === null ? 'unreadable' : 'readable'
	};
}

/**
 * One of the student's CTRS records of Indy Center that no gradesheet filed,
 * by VATUSA's id: anything else (another student's, another facility's, a
 * gradesheet's, an id that is no whole number) is null, which is a 404.
 */
export async function readOwnRecord(
	db: Database,
	env: RecordsEnv,
	cid: string,
	id: string,
	options: CacheOptions
): Promise<{ state: 'found'; record: OwnRecord } | { state: 'unreadable' } | null> {
	if (!/^\d{1,15}$/.test(id)) return null;
	const sheets = await db
		.select({ id: gradesheetsTable.id, vatusaRecordId: gradesheetsTable.vatusaRecordId })
		.from(gradesheetsTable)
		.where(eq(gradesheetsTable.cid, cid));
	const unfiled = await readUnfiled(env, cid, sheets, options);
	if (unfiled === null) return { state: 'unreadable' };

	const record = unfiled.find((candidate) => candidate.id === Number(id));
	if (!record) return null;
	const nameOf = await teacherNames(db);
	return {
		state: 'found',
		record: {
			id: record.id,
			name: recordName(record),
			day: recordFacilityDay(record),
			at: atOf(record),
			teacher: nameOf(record.instructorId),
			position: record.position,
			minutes: minutesOf(record.duration),
			result: EXAM_RESULT[record.otsStatus] ?? null,
			notes: cleanCtrsNotes(record.notes)
		}
	};
}
