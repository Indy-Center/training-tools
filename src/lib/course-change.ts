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

/** The Course field's hint when it can't be changed. */
export const COURSE_LOCKED_HINT = 'Cannot be changed after training has started.';

/**
 * The request page's Course field: changeable only where Change course is
 * offered (`staffOffers()`, from the request's row; no row, no offer). Its hint
 * says why when it is not.
 */
export function courseField(offers: { changeCourse: boolean } | null): {
	disabled: boolean;
	hint: string | undefined;
} {
	const open = offers?.changeCourse ?? false;
	return { disabled: !open, hint: open ? undefined : COURSE_LOCKED_HINT };
}

/**
 * What the Change course dialog warns of: each thing the move clears from the
 * request, as a sentence. Empty when nothing is lost.
 */
export function courseChangeWarnings(
	request: Pick<Enrollment, 'vatusaAssignedOn' | 'vatusaCompletedOn'> & {
		course: string;
		/** A placing (and any plans it credited) is held. */
		placed: boolean;
		/** An edition of the course is kept. */
		editionKept: boolean;
	},
	to: string
): string[] {
	const warnings: string[] = [];
	if (writtenCourseLost(request, to)) {
		warnings.push('Their written-course dates are cleared: it has a different exam.');
	}
	if (request.placed) warnings.push('Their placing is cleared, with the lessons it credited.');
	if (request.editionKept) warnings.push('Their kept edition of the course is cleared.');
	return warnings;
}

/** Whether moving to `to` would lose a written-course date the request holds. */
export function writtenCourseLost(
	request: Pick<Enrollment, 'vatusaAssignedOn' | 'vatusaCompletedOn'> & { course: string },
	to: string
): boolean {
	const dated = request.vatusaAssignedOn !== null || request.vatusaCompletedOn !== null;
	return dated && !keepsWrittenCourse(request.course, to);
}
