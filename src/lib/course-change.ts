/**
 * Change course: what moving a waitlisted request to another course keeps.
 * Pure, so the dialog's warning and the action that clears the dates ask the
 * same thing.
 */
import type { Enrollment } from '$lib/db/schema/enrollments';
import { academyExamFor } from '$lib/vatusa-academy';

/**
 * Whether the written-course dates (assigned, completed, reminders sent) stay
 * with the request: both courses need the same VATUSA exam, or neither needs one.
 */
export function keepsWrittenCourse(from: string, to: string): boolean {
	return academyExamFor(from) === academyExamFor(to);
}

/** Whether moving to `to` would lose a written-course date the request holds. */
export function writtenCourseLost(
	request: Pick<Enrollment, 'vatusaAssignedOn' | 'vatusaCompletedOn'> & { course: string },
	to: string
): boolean {
	const dated = request.vatusaAssignedOn !== null || request.vatusaCompletedOn !== null;
	return dated && !keepsWrittenCourse(request.course, to);
}
