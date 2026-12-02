import { NOTIFICATION_PREFERENCES } from '$lib/db/schema/enrollments';
import type { EnrollmentErrors } from '$lib/enrollment';
import { academyExamFor } from '$lib/vatusa-academy';

/**
 * How the enrol form on `/` shows the `?/enroll` action's answer: which course
 * is chosen, the answers to fix and where focus goes. Pure, so it is tested
 * without rendering the form.
 */

/** What the action sends back, as far as the form reads it. */
export type EnrollmentFormAnswer =
	| {
			formError?: string;
			errors?: EnrollmentErrors;
			agreedError?: string;
			values?: { course?: string };
	  }
	| null
	| undefined;

/** The id of the alert for a refusal of the whole form, which takes focus. */
export const REFUSAL_ID = 'enroll-refusal';

/** The id of a course's card. */
export function courseControlId(code: string): string {
	return `course-${code}`;
}

/** The id of a contact option's radio. */
export function contactControlId(value: string): string {
	return `contact-${value}`;
}

/** The id of the availability box. */
export const AVAILABILITY_ID = 'availability';

/** The id of the agreement's tick box. */
export const AGREED_ID = 'agreed';

/** The course chosen when the form draws: what a refused form sent back, if still offered, or the first. */
export function firstCourse(courses: readonly string[], form: EnrollmentFormAnswer): string {
	const sent = form?.values?.course;
	return sent && courses.includes(sent) ? sent : courses[0];
}

/** Whether the VATUSA Academy note shows under the chosen course. */
export function showsAcademyNote(course: string): boolean {
	return academyExamFor(course) !== null;
}

/** An answer to fix: its message, and the control the summary links to. */
export type AnswerToFix = { message: string; controlId: string };

/** The field errors, in page order: course, availability, contact, agreement. */
export function answersToFix(
	form: EnrollmentFormAnswer,
	courses: readonly string[]
): AnswerToFix[] {
	if (!form) return [];
	const errors = form.errors ?? {};
	const found: (AnswerToFix | null)[] = [
		errors.course ? { message: errors.course, controlId: courseControlId(courses[0]) } : null,
		errors.availability ? { message: errors.availability, controlId: AVAILABILITY_ID } : null,
		errors.notificationPreference
			? {
					message: errors.notificationPreference,
					controlId: contactControlId(NOTIFICATION_PREFERENCES[0])
				}
			: null,
		form.agreedError ? { message: form.agreedError, controlId: AGREED_ID } : null
	];
	return found.filter((answer) => answer !== null);
}

/** The error summary's title. */
export function answersToFixTitle(count: number): string {
	return count === 1 ? 'One answer needs fixing' : `${count} answers need fixing`;
}

/** The id focus goes to after a refused post: the refusal's alert, or the first invalid control. */
export function focusTarget(form: EnrollmentFormAnswer, courses: readonly string[]): string | null {
	if (form?.formError) return REFUSAL_ID;
	return answersToFix(form, courses)[0]?.controlId ?? null;
}
