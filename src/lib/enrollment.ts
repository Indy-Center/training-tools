import { isEnrollableCourseCode, type CourseCode } from '$lib/courses';
import { NOTIFICATION_PREFERENCES, type NotificationPreference } from '$lib/db/schema/enrollments';

/**
 * Validation for the enrollment form.
 *
 * Pure, like `training-flow.ts`, so the rules are testable without a database,
 * a session or a form submission. The route calls this; the browser's own
 * `required` attributes are a convenience, not the enforcement.
 */

/** Long enough for "weeknights after 7pm eastern, most weekends", short enough to stay a Jira field. */
export const AVAILABILITY_MAX_LENGTH = 1000;

/**
 * The statuses a request's availability can be edited at: from the waitlist until
 * training ends. Paused or closed requests are never offered it.
 */
export const AVAILABILITY_STATUSES = ['waitlist', 'in-training', 'needs-catp'] as const;

export function mayEditAvailability(request: { status: string }): boolean {
	return (AVAILABILITY_STATUSES as readonly string[]).includes(request.status);
}

/** What someone typed as their availability: trimmed, required, at most 1,000 characters. */
export function validateAvailability(
	input: unknown
): { ok: true; value: string } | { ok: false; error: string } {
	const value = typeof input === 'string' ? input.trim() : '';
	if (!value) return { ok: false, error: 'Tell us roughly when you are available to train.' };
	if (value.length > AVAILABILITY_MAX_LENGTH) {
		return { ok: false, error: `Keep this under ${AVAILABILITY_MAX_LENGTH} characters.` };
	}
	return { ok: true, value };
}

export type EnrollmentInput = {
	course?: unknown;
	notificationPreference?: unknown;
	availability?: unknown;
};

export type EnrollmentValues = {
	course: CourseCode;
	notificationPreference: NotificationPreference;
	availability: string;
};

export type EnrollmentErrors = Partial<Record<keyof EnrollmentValues, string>>;

export type EnrollmentValidation =
	{ ok: true; values: EnrollmentValues } | { ok: false; errors: EnrollmentErrors };

function isNotificationPreference(value: unknown): value is NotificationPreference {
	return (
		typeof value === 'string' && (NOTIFICATION_PREFERENCES as readonly string[]).includes(value)
	);
}

export function validateEnrollment(input: EnrollmentInput): EnrollmentValidation {
	const errors: EnrollmentErrors = {};

	if (!isEnrollableCourseCode(input.course)) {
		errors.course = 'Choose the course you want to train for.';
	}

	if (!isNotificationPreference(input.notificationPreference)) {
		errors.notificationPreference = 'Choose how training staff should contact you.';
	}

	const typed = validateAvailability(input.availability);
	const availability = typed.ok ? typed.value : '';
	if (!typed.ok) errors.availability = typed.error;

	if (Object.keys(errors).length > 0) return { ok: false, errors };

	return {
		ok: true,
		values: {
			course: input.course as CourseCode,
			notificationPreference: input.notificationPreference as NotificationPreference,
			availability
		}
	};
}
