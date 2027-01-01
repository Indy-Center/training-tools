/**
 * Release this exam's words (decisions/0055): the examiner who holds the claim
 * on a rating exam, or a training admin, takes the examiner off the card with
 * a reason. Who may is `mayReleaseExam()` (`$lib/server/enrollments/examiners`);
 * the step is `releaseExam()` (`$lib/server/enrollments/completion`).
 *
 * Not under `$lib/server/`: the dialog checks the reason with the same words.
 */

/** The longest reason the dialog takes. */
export const RELEASE_REASON_MAX_LENGTH = 500;

/** No reason given: shown on the dialog's Reason field. */
export const RELEASE_REASON_REQUIRED = 'Give a reason for releasing this exam.';

/** A reason past `RELEASE_REASON_MAX_LENGTH`: shown on the same field. */
export const RELEASE_REASON_TOO_LONG = `Keep this under ${RELEASE_REASON_MAX_LENGTH} characters.`;

/** The card names nobody to release. */
export const RELEASE_NO_EXAMINER = 'This exam has no examiner to release.';

/** The card names someone else, and the actor isn't a training admin. */
export const releaseClaimedBy = (initials: string) =>
	`This exam is claimed by ${initials}, not you.`;

/** The card's note. */
export const releaseNote = (name: string, reason: string) =>
	`Rating exam claim released by ${name}: ${reason}.`;

/** The dialog's question. */
export const releaseTitle = (student: string) => `Release ${student}'s rating exam?`;

/** What is wrong with a reason, or null when it will do. */
export function releaseReasonError(reason: string): string | null {
	const text = reason.trim();
	if (!text) return RELEASE_REASON_REQUIRED;
	if (text.length > RELEASE_REASON_MAX_LENGTH) return RELEASE_REASON_TOO_LONG;
	return null;
}
