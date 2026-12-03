/**
 * Keeping a student's course edition on their request.
 *
 * A request keeps its course's current edition the first time its card is read
 * as In Training with a teacher, if the course is switched on for gradesheets
 * at that moment. The read itself (`applyIssueMove()`, or the board import's
 * insert) only marks the request as owed an edition, in the same write that
 * applies the card; `keepOwedEdition()` then reads the CMS and keeps it. When
 * the CMS can't be read the mark stays, and `fillOwedEditions()`, on the
 * 10-minute cron, keeps the edition that is current when it can.
 *
 * Once kept, an edition is never changed or cleared: every write here is
 * guarded on the request having none.
 */
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { CmsError } from '$lib/server/cms';
import { getCurrentEdition, getEdition, type CourseEdition } from '$lib/server/cms/courseware';
import { isOpenEnrollmentStatus } from '$lib/training-flow';

/** What the rules below need of a request as it stood before a card read. */
type Before = Pick<
	Enrollment,
	'status' | 'teacher' | 'editionId' | 'editionOwedAt' | 'teacherAssignedOn' | 'gradesheetsEndedOn'
>;

/** What a card read says the request is now. */
type CardRead = Pick<Enrollment, 'status' | 'teacher'>;

/**
 * Whether this read is the one a request's edition is kept at: the card reads
 * In Training with a teacher, and before it the request was on the waitlist or
 * had no teacher. `before` is null for a card the board import is inserting,
 * which counts when it is already In Training with a teacher.
 *
 * Never a change of teacher (it had one), a return from Needs CATP (or any
 * read after gradesheets ended for the request), or a move out of Removed,
 * which is a restore. Never twice: a request with an edition, or owed one,
 * keeps what it has.
 *
 * Whether the course is switched on is the caller's to ask, at this moment.
 */
export function isFirstAssignment(before: Before | null, read: CardRead): boolean {
	if (read.status !== 'in-training' || !read.teacher) return false;
	if (!before) return true;
	if (before.editionId !== null || before.editionOwedAt !== null) return false;
	if (before.gradesheetsEndedOn !== null) return false;
	if (before.status === 'needs-catp' || before.status === 'removed') return false;
	return before.status === 'waitlist' || !before.teacher;
}

/**
 * The day a teacher was assigned, after this read. The first value is kept;
 * otherwise the card's `Teacher Assigned`, or `today` (the facility day) when
 * the card's is empty at the read that moves it into In Training. A request
 * read as closed is not filled.
 */
export function teacherAssignedOnAfter(
	before: Before | null,
	read: CardRead,
	cardTeacherAssigned: string | null,
	today: string
): string | null {
	if (before?.teacherAssignedOn) return before.teacherAssignedOn;
	if (!isOpenEnrollmentStatus(read.status)) return null;
	if (cardTeacherAssigned) return cardTeacherAssigned;
	const movedIn = read.status === 'in-training' && before?.status !== 'in-training';
	return movedIn ? today : null;
}

/**
 * The day gradesheets ended for the request, after this read: `today` (the
 * facility day) the first time the card is read at Needs CATP, and that day
 * for good.
 */
export function gradesheetsEndedOnAfter(
	before: Before | null,
	read: CardRead,
	today: string
): string | null {
	if (before?.gradesheetsEndedOn) return before.gradesheetsEndedOn;
	return read.status === 'needs-catp' ? today : null;
}

/**
 * The edition a request kept, read from the CMS by its id through its kept
 * copy. Null when the request has none (not a gradesheet student), or the CMS
 * answers that there is no such published edition and no copy is kept. Throws
 * `CmsError` when the CMS can't be read and no copy is kept.
 */
export async function getKeptEdition(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Pick<Enrollment, 'editionId'>,
	now: Date
): Promise<CourseEdition | null> {
	if (enrollment.editionId === null) return null;
	return getEdition(env, db, enrollment.editionId, now);
}

/** Keep `edition` on every request for `course` that is owed one and has none, or just `id`. */
async function writeEdition(
	db: Database,
	edition: CourseEdition,
	where: { id: string } | { course: Enrollment['course'] },
	now: Date
): Promise<number> {
	const written = await db
		.update(enrollmentsTable)
		.set({
			editionId: edition.version.id,
			editionNumber: edition.version.number,
			editionOwedAt: null,
			updatedAt: now
		})
		.where(
			and(
				'id' in where
					? eq(enrollmentsTable.id, where.id)
					: eq(enrollmentsTable.course, where.course),
				isNotNull(enrollmentsTable.editionOwedAt),
				isNull(enrollmentsTable.editionId)
			)
		)
		.returning({ id: enrollmentsTable.id });
	return written.length;
}

/**
 * Keep the current edition for a request a card read has just marked as owed
 * one (`AppliedMove.owesEdition`, or the import's insert). Called wherever a
 * card read is applied: the webhook, the sweep, the read-back after a step
 * here, and the board import.
 *
 * Never throws, and is never a reason to fail the read: when the CMS can't be
 * read, or anything else goes wrong, the request stays owed and the `owed
 * editions` job fills it. So does a course whose current edition the CMS says
 * it does not have.
 */
export async function keepOwedEdition(
	env: Partial<Env> | undefined,
	db: Database,
	enrollmentId: string | null,
	now: Date
): Promise<void> {
	if (!enrollmentId) return;
	try {
		const row = await db.query.enrollmentsTable.findFirst({
			columns: { course: true, editionId: true, editionOwedAt: true },
			where: eq(enrollmentsTable.id, enrollmentId)
		});
		if (!row || row.editionId !== null || row.editionOwedAt === null) return;

		const edition = await getCurrentEdition(env, db, row.course, now);
		if (!edition) {
			console.warn(
				'[training-tools] owed an edition, but the course has no published one',
				JSON.stringify({ enrollment: enrollmentId, course: row.course })
			);
			return;
		}
		await writeEdition(db, edition, { id: enrollmentId }, now);
	} catch (err) {
		console.error(
			'[training-tools] could not keep an edition; left owed',
			JSON.stringify({ enrollment: enrollmentId }),
			err instanceof CmsError ? err.message : err
		);
	}
}

export type OwedEditionsResult = {
	/** Requests owed an edition when the job started. */
	owed: number;
	/** Of those, how many now keep their course's current edition. */
	filled: number;
	/** Of those, how many are on a course the CMS says has no published edition. */
	noEdition: number;
};

/**
 * Fill every request owed an edition with its course's current one: one read
 * of the CMS per course that has any. Whether the course is still switched on
 * is not asked: switching off does not cancel an edition already owed.
 *
 * Null when nothing is owed, without asking the CMS. A course whose edition
 * can't be read leaves its requests owed; the others are still filled, and
 * then the first such error is thrown, so the job shows as failed and the next
 * run tries again.
 */
export async function fillOwedEditions(
	db: Database,
	env: Partial<Env> | undefined,
	now: Date
): Promise<OwedEditionsResult | null> {
	const owed = await db
		.select({ course: enrollmentsTable.course })
		.from(enrollmentsTable)
		.where(and(isNotNull(enrollmentsTable.editionOwedAt), isNull(enrollmentsTable.editionId)));
	if (owed.length === 0) return null;

	const result: OwedEditionsResult = { owed: owed.length, filled: 0, noEdition: 0 };
	let failure: unknown = null;

	for (const course of new Set(owed.map((row) => row.course))) {
		try {
			const edition = await getCurrentEdition(env, db, course, now);
			if (edition) result.filled += await writeEdition(db, edition, { course }, now);
			else result.noEdition += owed.filter((row) => row.course === course).length;
		} catch (err) {
			if (!(err instanceof CmsError)) throw err;
			failure ??= err;
		}
	}

	if (failure) throw failure;
	return result;
}
