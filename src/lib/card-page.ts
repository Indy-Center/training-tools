/**
 * A request's page, `/students/{cid}/enrollments/{key}`, where a training admin
 * sees and edits its TRK card, as the rest of the app refers to it. Client-safe:
 * pages link to it, and it lists the card's dates.
 *
 * See decisions/0040-admins-act-in-the-app-the-board-stays.md
 */

/** A request's page, for its student's CID and its TRK key (`TRK-14`). Notices prefix `SITE_URL`. */
export function enrollmentPagePath(cid: string, issueKey: string): string {
	return `/students/${encodeURIComponent(cid)}/enrollments/${encodeURIComponent(issueKey)}`;
}

/** The request's training records page, under its own. */
export function requestRecordsPath(cid: string, issueKey: string): string {
	return `${enrollmentPagePath(cid, issueKey)}/records`;
}

/**
 * Where a student's name leads a teacher: the request's page, or the
 * controller's page (`/students/{cid}`) for a request with no card yet.
 */
export function studentLink(cid: string, issueKey: string | null): string {
	return issueKey ? enrollmentPagePath(cid, issueKey) : `/students/${encodeURIComponent(cid)}`;
}

/**
 * The card's date fields an admin can see and edit, in the order the page
 * lists them. Keys are `JIRA_FIELDS`'. `Recommended for RE` and `RE Failed`
 * are stamped on the move too, and editable here like the rest.
 */
export const CARD_DATE_FIELDS = [
	{ key: 'trainingCompleted', label: 'Training Completed' },
	{ key: 'reCompleted', label: 'RE Completed' },
	{ key: 'recommendedForRe', label: 'Recommended for RE' },
	{ key: 'reFailed', label: 'RE Failed' },
	{ key: 'teacherAssigned', label: 'Teacher Assigned' },
	{ key: 'removed', label: 'Removed' },
	{ key: 'vatusaAssigned', label: 'VATUSA Assigned' },
	{ key: 'vatusaCompleted', label: 'VATUSA Completed' }
] as const;

export type CardDateKey = (typeof CARD_DATE_FIELDS)[number]['key'];

/** One TRK card as Jira has it now, read by `fetchCard()`. */
export type Card = {
	/** TRK's status name, as the board shows it (`Needs CATP`). */
	status: string | null;
	/** `Teacher`'s value: initials. */
	teacher: string | null;
	/** `RE Instructor`'s value: initials, or `VATUSA`. */
	reInstructor: string | null;
	/** As the card holds them, `YYYY-MM-DD`, or null when empty. */
	dates: Record<CardDateKey, string | null>;
	/** `RE Attempts`: rating exams taken, counted on the move. Shown, never edited here. Null when empty. */
	reAttempts: number | null;
	/** `Removal Reason`'s label (`No response`), as the card holds it. Shown, and set only by a move to Removed. */
	removalReason: string | null;
};

/** A reason Edit card and `/waitlist`'s Remove offer: our name for it, and Jira's label. */
export type RemovalReasonChoice = { name: string; label: string };

/** A stage Edit card offers: the card's own, or where a move Jira offers now leads. */
export type StageChoice = {
	/** TRK's status name, as the board shows it. */
	name: string;
	/** Audit, where a card without its evidence is held (0024): the form warns. */
	audit: boolean;
	/** A move to Removed from another stage: the form asks why, and a save without a reason is refused. */
	removal: boolean;
};
