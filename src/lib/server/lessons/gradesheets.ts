/**
 * Gradesheets: the lessons filed for a request (`gradesheets`), as they are
 * read. One is written only by `fileDraft()` in `./drafts`, in the step that
 * deletes its draft; where it stands with VATUSA is `./vatusa-filing`'s.
 */
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import type { FiledLesson } from '$lib/passing';
import type { ReportLesson } from '$lib/course-report';
import { getEnrollment } from '$lib/server/enrollments';
import { getPeople } from '$lib/server/roster';
import { getActiveTeacher, getCurrentQualifications } from '$lib/server/teachers';
import { mayTeach } from '$lib/teachers';
import { isTrainingAdmin } from '$lib/utils/permissions';

/** A gradesheet by its id, whoever's it is: the caller decides who may read it. */
export async function getGradesheet(db: Database, id: string): Promise<Gradesheet | null> {
	const sheet = await db.query.gradesheetsTable.findFirst({ where: eq(gradesheetsTable.id, id) });
	return sheet ?? null;
}

/** A gradesheet's student as people are named: the roster's name, else their request's, else the CID. */
export async function gradesheetStudentNames(
	db: Database,
	sheets: readonly Pick<Gradesheet, 'cid' | 'enrollmentId'>[]
): Promise<(sheet: Pick<Gradesheet, 'cid'>) => string> {
	const names = new Map<string, string>();
	if (sheets.length > 0) {
		const people = await getPeople(db);
		for (const sheet of sheets) {
			if (names.has(sheet.cid)) continue;
			const name =
				people.get(sheet.cid)?.name ?? (await getEnrollment(db, sheet.enrollmentId))?.submittedName;
			names.set(sheet.cid, name ?? sheet.cid);
		}
	}
	return (sheet) => names.get(sheet.cid) ?? sheet.cid;
}

type Session = NonNullable<App.Locals['session']>;

/**
 * How someone reads a gradesheet: `own` as its student; `staff` as a training
 * admin (0056), who alone gets the page's staff-only lines. Holding
 * `training:students:manage` without being one is not staff here.
 */
export type GradesheetReader = { own: boolean; staff: boolean };

/**
 * Who may read a gradesheet: its student, a teacher on the roster whose
 * qualification on its course is Training, Teacher, or Teacher and Evaluator
 * (any teacher, on a course with no exam), and a training admin. Null for
 * anyone else, which its page answers with a 404. No exception for the filing
 * teacher.
 */
export async function gradesheetReader(
	db: Database,
	session: Session,
	sheet: Pick<Gradesheet, 'cid' | 'course' | 'voidWrongStudent'>
): Promise<GradesheetReader | null> {
	const own = sheet.cid === session.user.cid;
	const staff = isTrainingAdmin(session.roles);
	if (staff) return { own, staff };
	// Filed for the wrong student, and voided: its student gets the 404 of one never filed.
	if (own) return sheet.voidWrongStudent && !staff ? null : { own, staff };

	const teacher = await getActiveTeacher(db, session.user.cid);
	if (!teacher) return null;
	const levels = new Map<string, string>(
		(await getCurrentQualifications(db, teacher.cid)).map((row) => [row.code, row.level])
	);
	// A teacher in training reads the course they are learning to teach.
	return mayTeach(sheet.course, levels) || levels.get(sheet.course) === 'training'
		? { own, staff }
		: null;
}

/** A lesson as its student's page names it: what was taught, when, by whom, and the comments. */
export type LessonSummary = Pick<
	Gradesheet,
	'id' | 'planCode' | 'planTitle' | 'startedAt' | 'teacherCid' | 'generalComments' | 'result'
>;

/**
 * THE filter: a request's lessons are its gradesheets on the course the
 * request is on now. After Change course the old course's gradesheets stay
 * on the request as records (the records panels read them by request or
 * teacher, never through this) and count towards nothing here.
 */
function onRequestsCourse(enrollmentId: string) {
	return and(
		eq(gradesheetsTable.enrollmentId, enrollmentId),
		eq(
			gradesheetsTable.course,
			sql`(select ${enrollmentsTable.course} from ${enrollmentsTable} where ${enrollmentsTable.id} = ${enrollmentId})`
		)
	);
}

/** The latest lesson filed for a request by its start (a voided one is none), or null before any. */
export async function lastLesson(
	db: Database,
	enrollmentId: string
): Promise<LessonSummary | null> {
	const [row] = await db
		.select({
			id: gradesheetsTable.id,
			planCode: gradesheetsTable.planCode,
			planTitle: gradesheetsTable.planTitle,
			startedAt: gradesheetsTable.startedAt,
			teacherCid: gradesheetsTable.teacherCid,
			generalComments: gradesheetsTable.generalComments,
			result: gradesheetsTable.result
		})
		.from(gradesheetsTable)
		.where(and(onRequestsCourse(enrollmentId), isNull(gradesheetsTable.voidedAt)))
		.orderBy(desc(gradesheetsTable.startedAt), desc(gradesheetsTable.filedAt))
		.limit(1);
	return row ?? null;
}

/**
 * Every gradesheet of a student, on any request: its id and VATUSA's id for
 * its record once that is kept. What tells a record a gradesheet filed from
 * one filed on VATUSA's own form.
 */
export async function studentGradesheets(
	db: Database,
	cid: string
): Promise<Pick<Gradesheet, 'id' | 'vatusaRecordId'>[]> {
	return db
		.select({ id: gradesheetsTable.id, vatusaRecordId: gradesheetsTable.vatusaRecordId })
		.from(gradesheetsTable)
		.where(eq(gradesheetsTable.cid, cid));
}

/**
 * A student's voided gradesheets, on any request, as `studentGradesheets`
 * gives them. A voided one counts towards nothing, its record on VATUSA
 * included while that is still owed its delete.
 */
export async function voidedGradesheets(
	db: Database,
	cid: string
): Promise<Pick<Gradesheet, 'id' | 'vatusaRecordId'>[]> {
	return db
		.select({ id: gradesheetsTable.id, vatusaRecordId: gradesheetsTable.vatusaRecordId })
		.from(gradesheetsTable)
		.where(and(eq(gradesheetsTable.cid, cid), isNotNull(gradesheetsTable.voidedAt)));
}

/**
 * Each gradesheet of a request as stored, by its id: its plan's code, result
 * and lines. What a recalculation is compared with, and what names the tasks
 * it would leave met nowhere.
 */
export async function storedGradesheets(
	db: Database,
	enrollmentId: string
): Promise<Map<string, Pick<Gradesheet, 'planCode' | 'result' | 'lines'>>> {
	const rows = await db
		.select({
			id: gradesheetsTable.id,
			planCode: gradesheetsTable.planCode,
			result: gradesheetsTable.result,
			lines: gradesheetsTable.lines
		})
		.from(gradesheetsTable)
		.where(eq(gradesheetsTable.enrollmentId, enrollmentId));
	return new Map(rows.map(({ id, ...row }) => [id, row]));
}

/**
 * The lessons filed for a request, in filing order, as `$lib/passing` reads
 * them: what decides passing, outstanding and next for its student. A voided
 * gradesheet counts towards nothing, so it is not here.
 */
export async function filedLessons(db: Database, enrollmentId: string): Promise<FiledLesson[]> {
	return (await namedLessons(db, enrollmentId))
		.filter((lesson) => lesson.voided === null)
		.map(
			({
				planCode: _code,
				planTitle: _title,
				vatusaRecordId: _record,
				voided: _voided,
				result: _result,
				...lesson
			}) => lesson
		);
}

/**
 * The gradesheets a report reads (`$lib/course-report`): a course's on one
 * edition, or one request's, voided ones and tests too, which the report
 * leaves out. Each is its request's lesson: a request is the report's student.
 * In filing order, which settles two with the same start.
 */
export async function reportLessons(
	db: Database,
	of: { course: string; editionId: string } | { enrollmentId: string }
): Promise<ReportLesson[]> {
	const rows = await db
		.select({
			id: gradesheetsTable.id,
			enrollmentId: gradesheetsTable.enrollmentId,
			lessonPlanId: gradesheetsTable.lessonPlanId,
			planCode: gradesheetsTable.planCode,
			planTitle: gradesheetsTable.planTitle,
			editionId: gradesheetsTable.editionId,
			startedAt: gradesheetsTable.startedAt,
			durationMinutes: gradesheetsTable.durationMinutes,
			minimum: gradesheetsTable.minimum,
			lines: gradesheetsTable.lines,
			voidedAt: gradesheetsTable.voidedAt,
			vatusaTestAt: gradesheetsTable.vatusaTestAt
		})
		.from(gradesheetsTable)
		.where(
			'enrollmentId' in of
				? eq(gradesheetsTable.enrollmentId, of.enrollmentId)
				: and(eq(gradesheetsTable.course, of.course), eq(gradesheetsTable.editionId, of.editionId))
		)
		.orderBy(asc(gradesheetsTable.filedAt));
	return rows.map((row) => ({
		id: row.id,
		student: row.enrollmentId,
		planId: row.lessonPlanId,
		planCode: row.planCode,
		planTitle: row.planTitle,
		editionId: row.editionId,
		startedAt: row.startedAt,
		durationMinutes: row.durationMinutes,
		minimumPosition: row.minimum?.position ?? null,
		lines: row.lines.map((line) => ({
			taskId: line.taskId,
			number: line.number,
			name: line.name,
			required: line.required,
			mark: line.mark,
			reason: line.mark === null ? null : line.reason
		})),
		voided: row.voidedAt !== null,
		test: row.vatusaTestAt !== null
	}));
}

/**
 * The plans each request has passed, by request id: its kept passes
 * (`lessonPasses`), which the request's page reads as a plan's standing. For
 * the requests `reportLessons()` reads for the same `of`.
 */
export async function reportPasses(
	db: Database,
	of: { course: string; editionId: string } | { enrollmentId: string }
): Promise<Record<string, string[]>> {
	const rows = await db
		.select({ id: enrollmentsTable.id, passes: enrollmentsTable.lessonPasses })
		.from(enrollmentsTable)
		.where(
			'enrollmentId' in of
				? eq(enrollmentsTable.id, of.enrollmentId)
				: sql`${enrollmentsTable.id} in (select ${gradesheetsTable.enrollmentId} from ${gradesheetsTable} where ${gradesheetsTable.course} = ${of.course} and ${gradesheetsTable.editionId} = ${of.editionId})`
		);
	return Object.fromEntries(rows.map((row) => [row.id, Object.keys(row.passes ?? {})]));
}

/**
 * The editions of a course that have gradesheets counting towards its report
 * (neither voided nor tests): each edition's id and number, newest first.
 */
export async function reportEditions(
	db: Database,
	course: string
): Promise<{ id: string; number: number | null }[]> {
	return db
		.selectDistinct({ id: gradesheetsTable.editionId, number: gradesheetsTable.editionNumber })
		.from(gradesheetsTable)
		.where(
			and(
				eq(gradesheetsTable.course, course),
				isNull(gradesheetsTable.voidedAt),
				isNull(gradesheetsTable.vatusaTestAt)
			)
		)
		.orderBy(desc(gradesheetsTable.editionNumber));
}

/**
 * A filed lesson as passing reads it, with its plan's code and title, its
 * result as stored (what every page shows), its VATUSA record, and whether it
 * was voided and, if so, for the wrong student.
 */
export type NamedLesson = FiledLesson &
	Pick<Gradesheet, 'planCode' | 'planTitle' | 'vatusaRecordId' | 'result'> & {
		voided: { wrongStudent: boolean } | null;
	};

/**
 * The lessons filed for a request, in filing order, voided ones too, each
 * with what the student's timeline names it by, its stored result and
 * VATUSA's id for its record.
 * `filedLessons()` is these less the voided.
 */
export async function namedLessons(db: Database, enrollmentId: string): Promise<NamedLesson[]> {
	const rows = await db
		.select({
			id: gradesheetsTable.id,
			lessonPlanId: gradesheetsTable.lessonPlanId,
			planCode: gradesheetsTable.planCode,
			planTitle: gradesheetsTable.planTitle,
			startedAt: gradesheetsTable.startedAt,
			minimum: gradesheetsTable.minimum,
			lines: gradesheetsTable.lines,
			result: gradesheetsTable.result,
			vatusaRecordId: gradesheetsTable.vatusaRecordId,
			voidedAt: gradesheetsTable.voidedAt,
			voidWrongStudent: gradesheetsTable.voidWrongStudent
		})
		.from(gradesheetsTable)
		.where(onRequestsCourse(enrollmentId))
		.orderBy(asc(gradesheetsTable.filedAt));
	return rows.map((row) => ({
		id: row.id,
		planId: row.lessonPlanId,
		planCode: row.planCode,
		planTitle: row.planTitle,
		startedAt: row.startedAt,
		minimumPosition: row.minimum?.position ?? null,
		lines: row.lines.map(({ taskId, required, mark }) => ({ taskId, required, mark })),
		result: row.result,
		vatusaRecordId: row.vatusaRecordId,
		voided: row.voidedAt ? { wrongStudent: row.voidWrongStudent === true } : null
	}));
}
