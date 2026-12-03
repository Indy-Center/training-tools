/**
 * The Training records panel's records: a controller's VATUSA training
 * records, read through the shared cache, with our teachers' names, cleaned
 * notes and gradesheet lessons in place; and the narrowing to one request.
 */
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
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

/** The records, or that VATUSA can't be read (refused, no answer, no key) and none is kept. */
export type RecordsPanel = { readable: true; records: TrainingRecordRow[] } | { readable: false };

const EXAM: Record<number, ExamStatus | undefined> = { 1: 'passed', 2: 'failed', 3: 'recommended' };
const LOCATION: Record<number, RecordLocation | undefined> = {
	0: 'Classroom',
	1: 'Live',
	2: 'Sweatbox'
};

/**
 * Every training record `cid` has on VATUSA, newest first, as the panel shows
 * them: Indy Center's, and every facility's with `otherFacilities` (training
 * admins only). A record whose VATUSA id is in `lessons` is that gradesheet's
 * and shows as its lesson; none are until gradesheets keep their ids.
 */
export async function readRecordsPanel(
	db: Database,
	env: RecordsEnv,
	cid: string,
	options: CacheOptions & {
		otherFacilities: boolean;
		lessons?: ReadonlyMap<number, RecordLesson>;
	}
): Promise<RecordsPanel> {
	let records: CtrsRecord[];
	try {
		records = await readTrainingRecords(env, cid, options);
	} catch (error) {
		console.error('[training-tools] training records: VATUSA could not be read', error);
		return { readable: false };
	}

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

	const shown = records
		.filter((record) => options.otherFacilities || record.facility === FACILITY_ID)
		.sort((a, b) => b.sessionDate.localeCompare(a.sessionDate) || b.id - a.id);

	return {
		readable: true,
		records: shown.map((record) =>
			rowOf(
				record,
				String(record.studentId || cid),
				people,
				nameOf(record.instructorId),
				options.lessons
			)
		)
	};
}

/**
 * Every record `teacherCid` has filed at Indy Center, all time, newest first,
 * as the panel shows them (it names each record's student). They come from the
 * facility's one list, through the shared cache. A student off our roster is
 * "CID {n}".
 */
export async function readTeacherRecordsPanel(
	db: Database,
	env: RecordsEnv,
	teacherCid: string,
	options: CacheOptions & { lessons?: ReadonlyMap<number, RecordLesson> }
): Promise<RecordsPanel> {
	let records: CtrsRecord[];
	try {
		records = await readFacilityRecords(env, options);
	} catch (error) {
		console.error('[training-tools] teacher records: VATUSA could not be read', error);
		return { readable: false };
	}

	const people = await getPeople(db);
	const instructor = people.get(teacherCid)?.name ?? `CID ${teacherCid}`;
	const shown = records
		.filter((record) => String(record.instructorId) === teacherCid)
		.sort((a, b) => b.sessionDate.localeCompare(a.sessionDate) || b.id - a.id);

	return {
		readable: true,
		records: shown.map((record) =>
			rowOf(record, String(record.studentId), people, instructor, options.lessons)
		)
	};
}

function rowOf(
	record: CtrsRecord,
	student: string,
	people: Awaited<ReturnType<typeof getPeople>>,
	instructor: string,
	lessons: ReadonlyMap<number, RecordLesson> | undefined
): TrainingRecordRow {
	return {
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
		lesson: lessons?.get(record.id) ?? null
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
 * narrow to.
 */
export function narrowToRequest(
	records: readonly TrainingRecordRow[],
	request: Pick<Enrollment, 'course' | 'status' | 'createdAt' | 'statusSince'>,
	now: Date,
	otherFacilities = false
): { records: TrainingRecordRow[]; lead: RecordsLead | null } {
	const types = COURSE_POSITION_TYPES[request.course];
	if (request.status === 'waitlist' || !types) return { records: [], lead: null };

	const closed = (CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(request.status);
	const from = toFacilityDate(request.createdAt);
	const to = closed && request.statusSince ? toFacilityDate(request.statusSince) : null;
	const last = to ?? toFacilityDate(now);

	return {
		records: records.filter(
			(record) =>
				(otherFacilities || record.facility === FACILITY_ID) &&
				types.includes(record.position.split('_').at(-1) ?? '') &&
				record.day >= from &&
				record.day <= last
		),
		lead: { types, from, to }
	};
}
