import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import type { TeachersRead } from '$lib/server/teachers/initials';
import { heldBehind, jiraOptionValue } from '$lib/teachers';

/**
 * The CID a request holds behind each name on its card: `teacherCid` behind
 * `Teacher`, `reInstructorCid` behind `RE Instructor`.
 *
 * Each is written in the step's card write, straight after Jira accepts the
 * field and before anything else can fail: the held CID then says who the app
 * put on the card, whatever value the board's list names them by. Our row's
 * `teacher` and `reInstructor` still follow from the card's read-back, which
 * also keeps, clears or resolves the CID behind each (`heldCidAfter()`).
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

/**
 * The CID to hold behind one of a card's names once the card has been read:
 * `card` is the value read, `row` what our row had and `held` the CID behind
 * that.
 *
 * - A card that names nobody holds nobody.
 * - The held CID stays while the card still shows the value our row has (the
 *   CID decides even after its holder changes their initials), and when the
 *   card shows what this app writes for its holder: their CID, or the value
 *   the board's list names them by (`jiraOptionValue()`). That is the read
 *   that follows the app's own write, which holds the CID before our row has
 *   the new name.
 * - Any other value is one the app didn't write, whoever was held before: it
 *   is the active teacher whose CID it is, or the one active teacher who holds
 *   it as their pair in identity. Two holders, or none, and nobody is held:
 *   initials decide (`isTheirs()`).
 *
 * `teachers` is asked only where the first two can't answer. While identity
 * can't be asked about every teacher (or with no `teachers` at all), who holds
 * a pair can't be told: only a CID on the card is matched, and a held CID the
 * card's new value can't be checked against is let go rather than left
 * deciding for a name that may be someone else's.
 */
export async function heldCidAfter(
	card: string | null,
	row: string | null,
	held: string | null,
	teachers: (() => Promise<TeachersRead>) | null
): Promise<string | null> {
	const value = card?.trim().toUpperCase();
	if (!value) return null;
	if (held && (heldBehind(card, row, held) || value === held)) return held;
	if (!teachers) return null;

	const read = await teachers();
	const complete = read.failed.length === 0;
	const active = read.teachers.filter((teacher) => teacher.removedAt === null);

	if (held && complete) {
		const holder = active.find((teacher) => teacher.cid === held);
		if (holder && value === jiraOptionValue(holder)) return held;
	}

	const byCid = active.find((teacher) => teacher.cid === value);
	if (byCid) return byCid.cid;
	if (!complete) return null;

	// Identity's own pairs: the list's `initials` is null for the newer holders
	// of a shared pair, who hold it all the same.
	const holders = active.filter(
		(teacher) => (teacher.initials ?? teacher.sharedInitials?.initials ?? null) === value
	);
	return holders.length === 1 ? holders[0].cid : null;
}
