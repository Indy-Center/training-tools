import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Each teacher's share of a student's training for a request at Rating Exam,
 * as the CTRS read-back last read it from VATUSA, and when (the 40% rule,
 * `$lib/server/enrollments/training-share.ts`). `/teach`'s list reads these,
 * and so does a live check whose read of VATUSA fails. Gone when the card
 * leaves Rating Exam.
 *
 * Keyed on the request's id with no foreign key, like the rest of our training
 * data (0006). Bookkeeping: losing a row costs one read of VATUSA.
 */
export const examinerSharesTable = sqliteTable('examiner_shares', {
	/** The request (`enrollments.id`). */
	enrollmentId: text('enrollment_id').primaryKey(),
	/** Each teacher's counted lesson time, in seconds, by CID; empty when none was counted. */
	seconds: text('seconds', { mode: 'json' }).$type<Record<string, number>>().notNull(),
	/** When VATUSA was read for them. */
	readAt: integer('read_at', { mode: 'timestamp_ms' }).notNull()
});
