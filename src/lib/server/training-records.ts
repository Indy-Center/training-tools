/**
 * The Training records panel's records: a controller's VATUSA training
 * records, read through the shared cache, with our teachers' names, cleaned
 * notes and their gradesheets listed among them; and the narrowing to one
 * request.
 */
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { asc, eq } from 'drizzle-orm';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import { RESULT_BADGE } from '$lib/lesson-result';
import { gradesheetReader } from '$lib/server/lessons/gradesheets';
import { teachersTable } from '$lib/db/schema/teachers';
import { CLOSED_ENROLLMENT_STATUSES, type Enrollment } from '$lib/db/schema/enrollments';
import { getPeople } from '$lib/server/roster';
import { toFacilityDate } from '$lib/server/jira/progress';
import type {
	ExamStatus,
	RecordLesson,
	RecordLocation,
	RecordsLead,
	TrainingRecordRow
} from '$lib/training-records';
import { cleanCtrsNotes } from './ctrs-notes';
import { recordFacilityDay, type CtrsRecord } from './ctrs-records';
import type { CacheOptions } from './vatusa-cache';
import { readFacilityRecords, readTrainingRecords, type RecordsEnv } from './vatusa-records';

/**
 * The rows, and whether VATUSA could be read (not when it refused, gave no
 * answer or has no key, and none is kept). Unreadable, the rows are the
 * gradesheets alone.
 */
export type RecordsPanel = { readable: boolean; records: TrainingRecordRow[] };

/**
 * A gradesheet as the panel lists it. The caller gives its result's badge and
 * whether the viewer may open it (`gradesheetReader()`).
 */
export type PanelGradesheet = Pick<
	Gradesheet,
	| 'id'
	| 'cid'
	| 'planCode'
	| 'planTitle'
	| 'teacherCid'
	| 'startedAt'
	| 'durationMinutes'
	| 'location'
	| 'position'
	| 'vatusaRecordId'
> &
	Pick<RecordLesson, 'voided' | 'result' | 'linked'>;

const LESSON_LOCATION: Record<PanelGradesheet['location'], RecordLocation> = {
	classroom: 'Classroom',
	live: 'Live',
	sweatbox: 'Sweatbox'
};

/**
 * The gradesheets the panel lists: one request's, a student's (`cid`) on
 * every request, or a teacher's (`teacherCid`) on every request, voided ones
 * too. Each takes its result's badge from `resultOf` (none for a voided one),
 * and is linked when `gradesheetReader()` lets `session` read it.
 */
export async function panelGradesheets(
	db: Database,
	session: NonNullable<App.Locals['session']>,
	of: { enrollmentId: string } | { cid: string } | { teacherCid: string },
	resultOf: (sheet: Pick<Gradesheet, 'id' | 'enrollmentId' | 'result'>) => RecordLesson['result']
): Promise<PanelGradesheet[]> {
	const sheets = await db
		.select()
		.from(gradesheetsTable)
		.where(
			'enrollmentId' in of
				? eq(gradesheetsTable.enrollmentId, of.enrollmentId)
				: 'teacherCid' in of
					? eq(gradesheetsTable.teacherCid, of.teacherCid)
					: eq(gradesheetsTable.cid, of.cid)
		)
		.orderBy(asc(gradesheetsTable.filedAt));
	return Promise.all(
		sheets.map(async (sheet) => ({
			id: sheet.id,
			cid: sheet.cid,
			planCode: sheet.planCode,
			planTitle: sheet.planTitle,
			teacherCid: sheet.teacherCid,
			startedAt: sheet.startedAt,
			durationMinutes: sheet.durationMinutes,
			location: sheet.location,
			position: sheet.position,
			vatusaRecordId: sheet.vatusaRecordId,
			voided: sheet.voidedAt !== null,
			result: sheet.voidedAt === null ? resultOf(sheet) : null,
			linked: (await gradesheetReader(db, session, sheet)) !== null
		}))
	);
}

const EXAM: Record<number, ExamStatus | undefined> = { 1: 'passed', 2: 'failed', 3: 'recommended' };
const LOCATION: Record<number, RecordLocation | undefined> = {
	0: 'Classroom',
	1: 'Live',
	2: 'Sweatbox'
};

/**
 * The panel's rows for `sheets`. A sheet whose record is among `records` (by
 * the id it kept) takes its exam status and score; `records` null (VATUSA
 * unreadable) leaves whether it is filed unknown.
 */
function gradesheetRows(
	sheets: readonly PanelGradesheet[],
	records: readonly CtrsRecord[] | null,
	nameOf: (person: number | null) => string,
	studentOf: (sheet: PanelGradesheet) => TrainingRecordRow['student']
): TrainingRecordRow[] {
	const held = new Map((records ?? []).map((record) => [record.id, record]));
	return sheets.map((sheet): TrainingRecordRow => {
		const record = sheet.vatusaRecordId === null ? undefined : held.get(sheet.vatusaRecordId);
		return {
			key: `gradesheet:${sheet.id}`,
			id: sheet.vatusaRecordId,
			student: studentOf(sheet),
			day: sheet.startedAt.toISOString().slice(0, 10),
			at: `${sheet.startedAt.toISOString().slice(0, 19)}Z`,
			position: sheet.position,
			exam: record ? (EXAM[record.otsStatus] ?? null) : null,
			instructor: nameOf(Number(sheet.teacherCid)),
			minutes: sheet.durationMinutes,
			location: LESSON_LOCATION[sheet.location],
			score: record?.score ?? null,
			facility: FACILITY_ID,
			notes: '',
			lesson: {
				id: sheet.id,
				plan: sheet.planCode,
				title: sheet.planTitle,
				result: sheet.result,
				voided: sheet.voided,
				filed: records === null ? null : sheet.vatusaRecordId !== null,
				linked: sheet.linked
			}
		};
	});
}

/**
 * Every training record `cid` has on VATUSA, and every one of `gradesheets`
 * from the moment it is filed, newest first, as the panel shows them: Indy
 * Center's records, and every facility's with `otherFacilities` (training
 * admins only). A gradesheet whose record VATUSA holds (by the id it kept)
 * stands for that record, which isn't listed again. When VATUSA can't be read,
 * the gradesheets alone, without whether VATUSA holds them.
 */
export async function readRecordsPanel(
	db: Database,
	env: RecordsEnv,
	cid: string,
	options: CacheOptions & {
		otherFacilities: boolean;
		gradesheets?: readonly PanelGradesheet[];
	}
): Promise<RecordsPanel> {
	let records: CtrsRecord[] | null;
	try {
		records = await readTrainingRecords(env, cid, options);
	} catch (error) {
		console.error('[training-tools] training records: VATUSA could not be read', error);
		records = null;
	}
	const sheets = options.gradesheets ?? [];
	if (records === null && sheets.length === 0) return { readable: false, records: [] };

	const [people, teachers] = await Promise.all([
		getPeople(db),
		db.select({ cid: teachersTable.cid }).from(teachersTable)
	]);
	const teacherCids = new Set(teachers.map((row) => row.cid));
	const nameOf = (person: number | null) => {
		if (person === null) return 'CID unknown';
		const name = teacherCids.has(String(person)) ? people.get(String(person))?.name : undefined;
		return name ?? `CID ${person}`;
	};

	const student = { cid, name: people.get(cid)?.name ?? `CID ${cid}` };
	const lessons = gradesheetRows(sheets, records, nameOf, () => student);

	const theirs = new Set(sheets.map((sheet) => sheet.vatusaRecordId));
	const others = (records ?? [])
		.filter((record) => options.otherFacilities || record.facility === FACILITY_ID)
		.filter((record) => !theirs.has(record.id))
		.map((record) =>
			rowOf(record, String(record.studentId || cid), people, nameOf(record.instructorId))
		);

	return {
		readable: records !== null,
		records: [...lessons, ...others].sort(
			(a, b) => b.at.localeCompare(a.at) || (b.id ?? 0) - (a.id ?? 0) || b.key.localeCompare(a.key)
		)
	};
}

/**
 * Every gradesheet `teacherCid` filed, on any request, voided ones too, as the
 * panel lists them: each result as the gradesheet stores it, linked as
 * `gradesheetReader()` lets `session` read it.
 */
export function teacherPanelGradesheets(
	db: Database,
	session: NonNullable<App.Locals['session']>,
	teacherCid: string
) {
	return panelGradesheets(db, session, { teacherCid }, (sheet) => RESULT_BADGE[sheet.result]);
}

/**
 * Every record `teacherCid` has filed at Indy Center, all time, and every one
 * of `gradesheets` from the moment it is filed, newest first, as the panel
 * shows them (it names each row's student). The records come from the
 * facility's one list, through the shared cache. A gradesheet whose record
 * VATUSA holds stands for that record, which isn't listed again. A student off
 * our roster is "CID {n}". When VATUSA can't be read, the gradesheets alone,
 * without whether VATUSA holds them.
 */
export async function readTeacherRecordsPanel(
	db: Database,
	env: RecordsEnv,
	teacherCid: string,
	options: CacheOptions & { gradesheets?: readonly PanelGradesheet[] }
): Promise<RecordsPanel> {
	let records: CtrsRecord[] | null;
	try {
		records = await readFacilityRecords(env, options);
	} catch (error) {
		console.error('[training-tools] teacher records: VATUSA could not be read', error);
		records = null;
	}
	const sheets = options.gradesheets ?? [];
	if (records === null && sheets.length === 0) return { readable: false, records: [] };

	const people = await getPeople(db);
	const nameOf = (person: number | null) =>
		person === null ? 'CID unknown' : (people.get(String(person))?.name ?? `CID ${String(person)}`);
	const studentOf = (cid: string) => ({ cid, name: people.get(cid)?.name ?? `CID ${cid}` });

	const lessons = gradesheetRows(sheets, records, nameOf, (sheet) => studentOf(sheet.cid));
	const theirs = new Set(sheets.map((sheet) => sheet.vatusaRecordId));
	const instructor = nameOf(Number(teacherCid));
	const others = (records ?? [])
		.filter((record) => String(record.instructorId) === teacherCid && !theirs.has(record.id))
		.map((record) => rowOf(record, String(record.studentId), people, instructor));

	return {
		readable: records !== null,
		records: [...lessons, ...others].sort(
			(a, b) => b.at.localeCompare(a.at) || (b.id ?? 0) - (a.id ?? 0) || b.key.localeCompare(a.key)
		)
	};
}

function rowOf(
	record: CtrsRecord,
	student: string,
	people: Awaited<ReturnType<typeof getPeople>>,
	instructor: string
): TrainingRecordRow {
	return {
		key: `record:${record.id}`,
		id: record.id,
		student: { cid: student, name: people.get(student)?.name ?? `CID ${student}` },
		day: recordFacilityDay(record),
		at: `${record.sessionDate.slice(0, 10)}T${record.sessionDate.slice(11, 19) || '00:00:00'}Z`,
		position: record.position,
		exam: EXAM[record.otsStatus] ?? null,
		instructor,
		minutes: minutesOf(record.duration),
		location: record.location === null ? null : (LOCATION[record.location] ?? null),
		score: record.score,
		facility: record.facility,
		notes: cleanCtrsNotes(record.notes),
		lesson: null
	};
}

/** `HH:MM:SS` as whole minutes; null for none or one that can't be read. */
export function minutesOf(duration: string | null): number | null {
	const match = duration?.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
	if (!match) return null;
	return Number(match[1]) * 60 + Number(match[2]) + Math.round(Number(match[3] ?? 0) / 60);
}

/**
 * The position types each course trains on: the last part of a record's
 * callsign. A course not here (S-LC, Custom Training) has none listed.
 */
const COURSE_POSITION_TYPES: Partial<Record<string, string[]>> = {
	'S-GC': ['DEL', 'GND'],
	'A-GC': ['GND'],
	'A-LC': ['TWR'],
	'T-RC': ['APP', 'DEP'],
	'E-RC': ['CTR']
};

/**
 * One request's records, for its page: Indy Center's (every facility's with
 * `otherFacilities`, for training admins), on the course's position types,
 * from the facility day the request was made to the day it closed, or today.
 * None on the waitlist, and none for a course with no position types listed;
 * `lead` is what the line under the title says, null when there are none to
 * narrow to. The request's gradesheets, the rows with a lesson, all stay.
 */
export function narrowToRequest(
	records: readonly TrainingRecordRow[],
	request: Pick<Enrollment, 'course' | 'status' | 'createdAt' | 'statusSince'>,
	now: Date,
	otherFacilities = false
): { records: TrainingRecordRow[]; lead: RecordsLead | null } {
	const types = COURSE_POSITION_TYPES[request.course];
	if (request.status === 'waitlist' || !types) {
		return { records: records.filter((record) => record.lesson), lead: null };
	}

	const closed = (CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(request.status);
	const from = toFacilityDate(request.createdAt);
	const to = closed && request.statusSince ? toFacilityDate(request.statusSince) : null;
	const last = to ?? toFacilityDate(now);

	return {
		records: records.filter(
			(record) =>
				Boolean(record.lesson) ||
				((otherFacilities || record.facility === FACILITY_ID) &&
					types.includes(record.position.split('_').at(-1) ?? '') &&
					record.day >= from &&
					record.day <= last)
		),
		lead: { types, from, to }
	};
}
