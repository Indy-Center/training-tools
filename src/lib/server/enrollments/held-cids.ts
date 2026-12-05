import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';

/**
 * The CID a request holds behind each name this app writes on its card:
 * `teacherCid` behind `Teacher`, `reInstructorCid` behind `RE Instructor`.
 *
 * Each is written in the step's card write, straight after Jira accepts the
 * field and before anything else can fail: the held CID then says who the app
 * put on the card, whatever value the board's list names them by. Our row's
 * `teacher` and `reInstructor` still follow from the card's read-back.
 */

/** Hold `cid` as the teacher this app has just named on the card. */
export async function holdTeacherCid(db: Database, enrollmentId: string, cid: string) {
	await db
		.update(enrollmentsTable)
		.set({ teacherCid: cid })
		.where(eq(enrollmentsTable.id, enrollmentId));
}

/**
 * Hold `cid` as the examiner this app has just named on the card, or nobody
 * (null) once it has taken the name off.
 */
export async function holdExaminerCid(db: Database, enrollmentId: string, cid: string | null) {
	await db
		.update(enrollmentsTable)
		.set({ reInstructorCid: cid })
		.where(eq(enrollmentsTable.id, enrollmentId));
}
