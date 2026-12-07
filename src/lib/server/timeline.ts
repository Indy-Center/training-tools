import { and, eq, inArray, or } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { activityLogTable, type ActivityLogEntry } from '$lib/db/schema/activity-log';
import { certificationsTable, type Certification } from '$lib/db/schema/certifications';
import type { Comment } from '$lib/db/schema/comments';
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Gradesheet } from '$lib/db/schema/gradesheets';
import { RESULT_BADGE } from '$lib/lesson-result';
import type { ExamStatus, TrainingRecordRow } from '$lib/training-records';
import { getComments } from '$lib/server/comments';
import { teacherQualificationsTable, type TeacherQualification } from '$lib/db/schema/teachers';
import { enrollmentPagePath } from '$lib/card-page';
import { STATUS_LABELS } from '$lib/enrollment-status';
import { toFacilityDate } from '$lib/server/jira/progress';
import {
	activityTitle,
	statusLine,
	EXAMINER_EVENTS,
	REQUEST_EVENTS,
	type ActivityDetail,
	type ActivityEvent
} from '$lib/activity';
import {
	QUALIFICATION_LEVEL_LABELS,
	TEACHER_STATUS_LABELS,
	type TeacherStatus
} from '$lib/teachers';

/**
 * One controller's history, newest first: roster and teacher events from
 * `activity_log`, qualification changes from `teacher_qualifications`, and
 * certification grants and revocations from `certifications`.
 *
 * Read from each table's own record rather than copied into one log, so
 * nothing can disagree with the table it came from.
 *
 * **The one place to repoint** when this history moves to a central log on
 * identity: pages call `getTimeline()` and render `TimelineEntry`, and never
 * read these tables for history themselves.
 */

export type TimelineKind =
	'roster' | 'teacher' | 'request' | 'qualification' | 'certification' | 'comment';

export type TimelineEntry = {
	at: Date;
	/** `at` is a facility day with no time of day: drawn as a date. */
	day?: true;
	kind: TimelineKind;
	title: string;
	detail: string | null;
	/** CID of the person responsible; null when automatic. */
	actor: string | null;
	/** Short label shown beside the title — a credential code, usually. */
	tag: string | null;
	/** Something a training admin should look at. */
	flag: string | null;
	/** Where the title leads: a lesson's gradesheet, a request's page. */
	href?: string;
};

const GRANT_BASIS_LABELS: Record<string, string> = {
	'auto-arrival': 'Granted on arrival',
	training: 'Earned by completing the course',
	imported: 'Imported from the community site',
	manual: 'Set by training staff'
};

function statusLabel(value: unknown): string {
	return TEACHER_STATUS_LABELS[value as TeacherStatus] ?? String(value);
}

function orNotSet(value: unknown): string {
	return value === null || value === undefined || value === '' ? 'not set' : String(value);
}

/** The one line under an activity entry. Pure. */
export function describeActivity(
	event: ActivityEvent,
	detail: ActivityDetail | null,
	{ reasons = false }: { reasons?: boolean } = {}
): string | null {
	if (!detail) return null;

	const parts: string[] = [];
	if (detail.role) parts.push(detail.role);

	if ('from' in detail || 'to' in detail) {
		if (event === 'teacher.status') {
			parts.push(`${statusLabel(detail.from)} → ${statusLabel(detail.to)}`);
		} else if (event === 'teacher.availability' || event === 'teacher.message') {
			// Free text can run to paragraphs; the new value is what matters.
			parts.push(`Now: ${orNotSet(detail.to)}`);
		} else if (event === 'request.status') {
			// The title says where it moved to; this, where from.
			parts.push(`From ${STATUS_LABELS[String(detail.from)] ?? orNotSet(detail.from)}`);
		} else if (event === 'request.next-lesson') {
			parts.push(String(detail.to));
		} else if (event === 'request.teacher') {
			parts.push(
				detail.from ? `${orNotSet(detail.from)} → ${detail.to ?? 'nobody'}` : String(detail.to)
			);
		} else {
			parts.push(`${orNotSet(detail.from)} → ${orNotSet(detail.to)}`);
		}
	}

	if (detail.note) parts.push(detail.note);
	if (reasons && detail.reason) parts.push(detail.reason);
	return parts.length > 0 ? parts.join(' · ') : null;
}

function fromActivity(row: ActivityLogEntry, reasons: boolean): TimelineEntry {
	return {
		at: row.at,
		kind: row.event.startsWith('roster.')
			? 'roster'
			: REQUEST_EVENTS.includes(row.event)
				? 'request'
				: 'teacher',
		title: activityTitle(row.event, row.detail ?? null),
		detail: describeActivity(row.event, row.detail ?? null, { reasons }),
		actor: row.actor,
		tag: row.detail?.course ?? null,
		flag: null
	};
}

function fromQualifications(rows: readonly TeacherQualification[]): TimelineEntry[] {
	const entries: TimelineEntry[] = [];
	// A level change ends one row and starts the next at the same instant.
	// Only the start is worth showing then; an end on its own is a removal.
	const startedAt = new Set(rows.map((row) => `${row.code}@${row.startedAt.getTime()}`));

	for (const row of rows) {
		entries.push({
			at: row.startedAt,
			kind: 'qualification',
			title: `Qualified: ${QUALIFICATION_LEVEL_LABELS[row.level]}`,
			detail: row.note,
			actor: row.startedBy,
			tag: row.code,
			flag: null
		});

		if (row.endedAt && !startedAt.has(`${row.code}@${row.endedAt.getTime()}`)) {
			entries.push({
				at: row.endedAt,
				kind: 'qualification',
				title: `Qualification ended: back to ${QUALIFICATION_LEVEL_LABELS.none}`,
				detail: row.endedReason,
				actor: row.endedBy,
				tag: row.code,
				flag: null
			});
		}
	}

	return entries;
}

function fromCertifications(rows: readonly Certification[]): TimelineEntry[] {
	const entries: TimelineEntry[] = [];

	for (const row of rows) {
		entries.push({
			at: row.grantedAt,
			kind: 'certification',
			title: `${row.kind === 'endorsement' ? 'Endorsement' : 'Certification'} granted`,
			detail: [GRANT_BASIS_LABELS[row.grantBasis] ?? row.grantBasis, row.grantNote]
				.filter(Boolean)
				.join(' · '),
			actor: row.grantedBy,
			tag: row.code,
			flag: row.needsReview && !row.revokedAt ? 'Needs review' : null
		});

		if (row.revokedAt) {
			entries.push({
				at: row.revokedAt,
				kind: 'certification',
				title: `${row.kind === 'endorsement' ? 'Endorsement' : 'Certification'} revoked`,
				detail: row.revokedReason,
				actor: row.revokedBy,
				tag: row.code,
				flag: null
			});
		}
	}

	return entries;
}

/** A comment: `actor` is its author, `detail` its text, and there is no title. */
function fromComment(row: Comment): TimelineEntry {
	return {
		at: row.createdAt,
		kind: 'comment',
		title: 'commented',
		detail: row.text,
		actor: row.authorCid,
		tag: null,
		flag: null
	};
}

/**
 * A student's training as their log draws it: their requests and the lessons
 * filed for them. Read from what each row holds now, not from logged events,
 * so every student has it with no backfill and a line follows its date if the
 * card's changes.
 */
export type StudentHistory = {
	requests: readonly Pick<
		Enrollment,
		| 'id'
		| 'cid'
		| 'jiraIssueKey'
		| 'course'
		| 'status'
		| 'createdAt'
		| 'enrolledBy'
		| 'vatusaAssignedOn'
		| 'vatusaCompletedOn'
		| 'teacherAssignedOn'
		| 'reFailedOn'
		| 'statusSince'
		| 'withdrawnAt'
	>[];
	lessons: readonly Pick<
		Gradesheet,
		| 'id'
		| 'enrollmentId'
		| 'planCode'
		| 'planTitle'
		| 'teacherCid'
		| 'startedAt'
		| 'result'
		| 'voidedAt'
		| 'voidedByCid'
		| 'correctedAt'
		| 'correctedByCid'
	>[];
};

/**
 * The lines of a student's training. A card's date is a facility day with no
 * time (`day`): noon UTC is that day in every zone the facility's members
 * read it in. A request keeps only where it stands now, so one line says
 * that (`statusLine()`); the stages it passed through are in the log from
 * when they began to be logged, and those lines stand in for these
 * (`withoutLogged()`).
 */
function fromStudent(history: StudentHistory): TimelineEntry[] {
	const entries: TimelineEntry[] = [];
	const line = (
		tag: string,
		title: string,
		at: Date,
		more: Partial<Pick<TimelineEntry, 'day' | 'detail' | 'actor' | 'href'>> = {}
	) =>
		entries.push({
			at,
			kind: 'request',
			title,
			detail: null,
			actor: null,
			tag,
			flag: null,
			...more
		});

	for (const request of history.requests) {
		const { course } = request;
		// Each of a request's lines leads to its page, once it has a card to have one.
		const href = request.jiraIssueKey
			? enrollmentPagePath(request.cid, request.jiraIssueKey)
			: undefined;
		const onDay = (title: string, day: string | null) => {
			if (day) line(course, title, new Date(`${day}T12:00:00Z`), { day: true, href });
		};
		// Latest first, so lines on one day read newest first as the rest of the log does.
		const standing = request.status === 'waitlist' ? null : statusLine(request.status);
		const since = request.status === 'withdrawn' ? request.withdrawnAt : request.statusSince;
		if (standing && (since ?? request.statusSince)) {
			line(course, standing, (since ?? request.statusSince)!, { href });
		}
		onDay('Rating exam not passed', request.reFailedOn);
		onDay('Teacher assigned', request.teacherAssignedOn);
		onDay('VATUSA Academy course passed', request.vatusaCompletedOn);
		onDay('VATUSA Academy course assigned', request.vatusaAssignedOn);
		line(course, 'Requested training', request.createdAt, {
			detail: request.enrolledBy ? `Enrolled by ${request.enrolledBy}` : null,
			href
		});
	}

	const courseOf = new Map(history.requests.map((request) => [request.id, request.course]));
	for (const lesson of history.lessons) {
		const tag = courseOf.get(lesson.enrollmentId);
		if (!tag) continue;
		const plan = `${lesson.planCode} ${lesson.planTitle}`;
		// A lesson's lines lead to its gradesheet.
		const href = `/gradesheets/${lesson.id}`;
		line(tag, `Lesson: ${plan}`, lesson.startedAt, {
			detail: RESULT_BADGE[lesson.result].label,
			actor: lesson.teacherCid,
			href
		});
		if (lesson.correctedAt) {
			line(tag, `Lesson corrected: ${plan}`, lesson.correctedAt, {
				actor: lesson.correctedByCid,
				href
			});
		}
		if (lesson.voidedAt) {
			line(tag, `Lesson voided: ${plan}`, lesson.voidedAt, {
				actor: lesson.voidedByCid,
				href
			});
		}
	}
	return entries;
}

/**
 * The drawn lines the log doesn't already hold. Once an event is logged, its
 * line (who did it, and when to the second) stands in for the one drawn from
 * the request: the same words, on the same course, that facility day.
 */
function withoutLogged(
	drawn: readonly TimelineEntry[],
	logged: readonly TimelineEntry[]
): TimelineEntry[] {
	const key = (entry: TimelineEntry) =>
		`${entry.title}|${entry.tag}|${entry.day ? entry.at.toISOString().slice(0, 10) : toFacilityDate(entry.at)}`;
	const held = new Set(logged.map(key));
	return drawn.filter((entry) => !held.has(key(entry)));
}

/** Merge the sources, newest first. Pure. */
export function buildTimeline(input: {
	activity: readonly ActivityLogEntry[];
	qualifications: readonly TeacherQualification[];
	certifications: readonly Certification[];
	comments?: readonly Comment[];
	/** Their requests and lessons, for the student's page. */
	student?: StudentHistory;
	/** Show the reasons only training admins read (a placing's). */
	reasons?: boolean;
}): TimelineEntry[] {
	// A course's switch is logged under the admin who changed it, and is not their history.
	// A logged line about a request leads to that request's page: their newest
	// on the course it is tagged with, which is the one it happened on unless
	// they have trained on the course twice.
	const pages = new Map<string, string>();
	for (const request of [...(input.student?.requests ?? [])].sort(
		(a, b) => a.createdAt.getTime() - b.createdAt.getTime()
	)) {
		if (request.jiraIssueKey) {
			pages.set(request.course, enrollmentPagePath(request.cid, request.jiraIssueKey));
		}
	}
	const logged = input.activity
		.filter((row) => !row.event.startsWith('course.'))
		.map((row) => fromActivity(row, input.reasons ?? false))
		.map((entry) => {
			const href = entry.kind === 'request' && entry.tag ? pages.get(entry.tag) : undefined;
			return href ? { ...entry, href } : entry;
		});
	return [
		...logged,
		...fromQualifications(input.qualifications),
		...fromCertifications(input.certifications),
		...(input.comments ?? []).map(fromComment),
		...(input.student ? withoutLogged(fromStudent(input.student), logged) : [])
	].sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** An exam's line, by what VATUSA's record says of it. */
const EXAM_LINE: Record<ExamStatus, string> = {
	passed: 'Rating exam passed',
	failed: 'Rating exam not passed',
	recommended: 'Recommended for the rating exam'
};

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

/**
 * A student's log with their training records in it: a line for each session
 * VATUSA holds that no gradesheet stands for (a gradesheet's lesson has its
 * line already), and one for each exam a record carries. `records` are the
 * ones the page lists, so the log shows no record its reader may not read. An
 * exam the log already has on that day, from the request's own dates, is not
 * said twice. Pure.
 */
export function withRecords<T extends TimelineEntry>(
	entries: readonly T[],
	records: readonly TrainingRecordRow[]
): (T | TimelineEntry)[] {
	const said = new Set(entries.map((entry) => `${entry.title} ${dayOf(entry.at)}`));
	const added: TimelineEntry[] = [];
	for (const record of records) {
		const at = new Date(record.at);
		if (Number.isNaN(at.getTime())) continue;
		const where = [record.location, `with ${record.instructor}`].filter(Boolean).join(' ');
		const line = (title: string, detail: string) =>
			added.push({ at, kind: 'request', title, detail, actor: null, tag: null, flag: null });
		if (!record.lesson) line(`Training session: ${record.position}`, where);
		if (record.exam && !said.has(`${EXAM_LINE[record.exam]} ${dayOf(at)}`)) {
			line(EXAM_LINE[record.exam], `${record.position} · ${where}`);
		}
	}
	return [...entries, ...added].sort((a, b) => b.at.getTime() - a.at.getTime());
}

/**
 * One controller's timeline. Comments about them are left out unless the
 * caller asks (`comments: true`) after `maySeeComments()` allowed it, so a
 * page that never asks can never show them.
 */
export async function getTimeline(
	db: Database,
	cid: string,
	options?: {
		comments?: false;
		reasons?: boolean;
		examiner?: boolean;
		student?: StudentHistory;
	}
): Promise<(TimelineEntry & { kind: Exclude<TimelineKind, 'comment'> })[]>;
export async function getTimeline(
	db: Database,
	cid: string,
	options: {
		comments: boolean;
		reasons?: boolean;
		examiner?: boolean;
		student?: StudentHistory;
	}
): Promise<TimelineEntry[]>;
export async function getTimeline(
	db: Database,
	cid: string,
	options: {
		comments?: boolean;
		reasons?: boolean;
		examiner?: boolean;
		student?: StudentHistory;
	} = {}
): Promise<TimelineEntry[]> {
	// `student`: their requests and lessons, for the student's page only.
	// `examiner`: also the exams this person claimed or released, which are logged on their students.
	const own = eq(activityLogTable.cid, cid);
	const [activity, qualifications, certifications, comments] = await Promise.all([
		db
			.select()
			.from(activityLogTable)
			.where(
				options.examiner
					? or(
							own,
							and(
								eq(activityLogTable.actor, cid),
								inArray(activityLogTable.event, [...EXAMINER_EVENTS])
							)
						)
					: own
			),
		db.select().from(teacherQualificationsTable).where(eq(teacherQualificationsTable.cid, cid)),
		db.select().from(certificationsTable).where(eq(certificationsTable.cid, cid)),
		options.comments ? getComments(db, cid) : Promise.resolve([])
	]);

	return buildTimeline({
		activity,
		qualifications,
		certifications,
		comments,
		student: options.student,
		reasons: options.reasons
	});
}
