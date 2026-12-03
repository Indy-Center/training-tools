/**
 * Gradesheets: the lessons filed for a request (`gradesheets`), as they are
 * read. One is written only by `fileDraft()` in `./drafts`, in the step that
 * deletes its draft.
 */
import { asc, eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import type { FiledLesson } from '$lib/passing';

/** A gradesheet by its id, whoever's it is: the caller decides who may read it. */
export async function getGradesheet(db: Database, id: string): Promise<Gradesheet | null> {
	const sheet = await db.query.gradesheetsTable.findFirst({ where: eq(gradesheetsTable.id, id) });
	return sheet ?? null;
}

/**
 * The lessons filed for a request, in filing order, as `$lib/passing` reads
 * them: what decides passing, outstanding and next for its student.
 */
export async function filedLessons(db: Database, enrollmentId: string): Promise<FiledLesson[]> {
	const rows = await db
		.select({
			id: gradesheetsTable.id,
			lessonPlanId: gradesheetsTable.lessonPlanId,
			startedAt: gradesheetsTable.startedAt,
			minimum: gradesheetsTable.minimum,
			lines: gradesheetsTable.lines
		})
		.from(gradesheetsTable)
		.where(eq(gradesheetsTable.enrollmentId, enrollmentId))
		.orderBy(asc(gradesheetsTable.filedAt));
	return rows.map((row) => ({
		id: row.id,
		planId: row.lessonPlanId,
		startedAt: row.startedAt,
		minimumPosition: row.minimum?.position ?? null,
		lines: row.lines.map(({ taskId, required, mark }) => ({ taskId, required, mark }))
	}));
}
