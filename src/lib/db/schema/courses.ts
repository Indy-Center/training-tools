import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { InferSelectModel } from 'drizzle-orm';

export type CourseGradesheets = InferSelectModel<typeof courseGradesheetsTable>;

/**
 * Whether a course's lessons are graded with gradesheets: one row per course a
 * training admin has ever switched, with who last changed it and when. A
 * course with no row is off.
 *
 * Latest state only; each change is also an entry in `activity_log`
 * (`course.gradesheets`). See `$lib/server/courses/gradesheets.ts`.
 */
export const courseGradesheetsTable = sqliteTable('course_gradesheets', {
	/** The course's code, as `$lib/courses.ts` has it. */
	course: text('course').primaryKey(),
	switchedOn: integer('switched_on', { mode: 'boolean' }).notNull(),
	/** CID of the training admin who last changed it. */
	changedBy: text('changed_by').notNull(),
	changedAt: integer('changed_at', { mode: 'timestamp' }).notNull()
});
