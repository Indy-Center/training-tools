import { NOTIFICATION_PREFERENCES } from '$lib/db/schema/enrollments';
import type { EnrollmentErrors } from '$lib/enrollment';
import { loginUrl } from '$lib/identity-links';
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

/**
 * What the form keeps in the browser when the sign-in has expired under it, so
 * signing in again does not cost them what they typed. The browser's own: it is
 * never sent anywhere, and it is read once on the way back.
 */
export const ENROLL_DRAFT_KEY = 'enroll-draft';

/** The answers as typed, whatever state they are in. */
export type EnrollDraft = {
	course: string;
	availability: string;
	notificationPreference: string;
	agreed: boolean;
};

/** The part of `Storage` the draft uses, so tests pass a plain object. */
export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The tab's session storage, or null where the browser refuses it. */
export function browserDraftStorage(): DraftStorage | null {
	try {
		return sessionStorage;
	} catch {
		return null;
	}
}

/** The answers in a submitted form, as the action reads them. */
export function enrollDraftFrom(data: FormData): EnrollDraft {
	const text = (name: string) => {
		const value = data.get(name);
		return typeof value === 'string' ? value : '';
	};
	return {
		course: text('course'),
		availability: text('availability'),
		notificationPreference: text('notificationPreference'),
		agreed: data.get('agreed') === 'on'
	};
}

/** Whether a form result is the action finding the sign-in gone. */
export function isExpiredSignIn(result: { type: string; status?: number }): boolean {
	return result.type === 'error' && result.status === 401;
}

/**
 * On an expired sign-in: keep the answers, then go to sign in and back to `/` by
 * a full page load. Any other result is left alone (returns false). Keeping
 * fails quietly: without storage they still get to sign in. `pageUrl` is the
 * page's own URL, as a return URL must be absolute.
 */
export function keepDraftAndSignIn(
	result: { type: string; status?: number },
	answers: EnrollDraft,
	storage: DraftStorage | null,
	signIn: (url: string) => void,
	pageUrl: URL
): boolean {
	if (!isExpiredSignIn(result)) return false;
	try {
		storage?.setItem(ENROLL_DRAFT_KEY, JSON.stringify(answers));
	} catch {
		// A convenience only.
	}
	signIn(loginUrl(new URL('/', pageUrl).href));
	return true;
}

/** Forget the draft, for a page that does not show the form. */
export function dropEnrollDraft(storage: DraftStorage | null): void {
	try {
		storage?.removeItem(ENROLL_DRAFT_KEY);
	} catch {
		// Nothing to do.
	}
}

/**
 * The draft, read once: it is deleted whether or not it can be used. Only its
 * own fields, as the right kinds of value; null when there is none.
 */
export function takeEnrollDraft(storage: DraftStorage | null): EnrollDraft | null {
	let raw: string | null = null;
	try {
		raw = storage?.getItem(ENROLL_DRAFT_KEY) ?? null;
	} catch {
		return null;
	}
	dropEnrollDraft(storage);
	if (raw === null) return null;
	try {
		const stored: unknown = JSON.parse(raw);
		if (typeof stored !== 'object' || stored === null) return null;
		const record = stored as Record<string, unknown>;
		const text = (key: string) => (typeof record[key] === 'string' ? (record[key] as string) : '');
		const contact = text('notificationPreference');
		return {
			course: text('course'),
			availability: text('availability'),
			notificationPreference: (NOTIFICATION_PREFERENCES as readonly string[]).includes(contact)
				? contact
				: '',
			agreed: record.agreed === true
		};
	} catch {
		return null;
	}
}

/** The line above the form for answers brought back from signing in again. */
export const SIGNED_IN_AGAIN =
	'You’re signed in again, and your answers are as you left them. Check them and submit your request.';
