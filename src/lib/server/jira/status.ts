/**
 * Reading an enrollment's status back from its TRK issue.
 *
 * Pure: takes the issue fields Jira returned, gives back the columns to write.
 * The sweep and the webhook both go through `resolveStatusUpdate()`, so they
 * cannot disagree about what an issue means.
 *
 * See decisions/0014-enrollment-status-from-jira.md
 */
import type { EnrollmentStatus, NotificationPreference } from '$lib/db/schema/enrollments';
import { isOpenEnrollmentStatus } from '$lib/training-flow';
import { JIRA_FIELDS, JIRA_NOTIFICATION_OPTIONS } from './fields';

/** The contact option a card's select holds, by its option id. */
function notificationOf(option: { id?: string | null } | null | undefined) {
	return (
		(Object.entries(JIRA_NOTIFICATION_OPTIONS).find(([, id]) => id === option?.id)?.[0] as
			NotificationPreference | undefined) ?? null
	);
}

/** `Teacher` on the Student Enrollment issue type: a select of instructor initials. */
export const TEACHER_FIELD = 'customfield_10250';

/** `RE Instructor` on the same issue type: who runs the rating exam. Also initials, plus `VATUSA`. */
export const RE_INSTRUCTOR_FIELD = 'customfield_10254';

/** The only fields a status read asks Jira for. `updated` orders the reads. */
export const STATUS_FIELDS = [
	'status',
	TEACHER_FIELD,
	RE_INSTRUCTOR_FIELD,
	JIRA_FIELDS.availability,
	JIRA_FIELDS.notificationPreference,
	JIRA_FIELDS.vatusaAssigned,
	JIRA_FIELDS.vatusaCompleted,
	JIRA_FIELDS.teacherAssigned,
	JIRA_FIELDS.removed,
	JIRA_FIELDS.recommendedForRe,
	JIRA_FIELDS.reFailed,
	JIRA_FIELDS.reAttempts,
	JIRA_FIELDS.trainingCompleted,
	'updated'
] as const;

/**
 * TRK status names, lowercased, to ours.
 *
 * Matched by **name**, not id, for the same reason `transitionIssueToStatus()`
 * is: this workflow changed three times in one day, and a renamed status failing
 * to match (and being logged) is a far better failure than a recycled id being
 * silently mapped to the wrong thing.
 */
const JIRA_STATUS_MAP: Readonly<Record<string, EnrollmentStatus>> = {
	waitlist: 'waitlist',
	'in training': 'in-training',
	'rating exam': 'rating-exam',
	'needs catp': 'needs-catp',
	// Renamed on the board on 2026-10-06. The old name stays so a rename back,
	// or a webhook body sent before it, still reads.
	audit: 'certification-update',
	'certification update': 'certification-update',
	completed: 'completed',
	removed: 'removed',
	withdrawn: 'withdrawn'
};

export function mapJiraStatus(name: string | null | undefined): EnrollmentStatus | null {
	return JIRA_STATUS_MAP[name?.trim().toLowerCase() ?? ''] ?? null;
}

/** A card seen to change status: where our row had it, and where the card is now. */
export type CardMove = { from: EnrollmentStatus; to: EnrollmentStatus };

/** What a move writes to the card: field id to value. */
export type MoveFields = Record<string, string | number | null>;

/**
 * `RE Attempts` as the card holds it. Jira's number field is a float (`2.0`
 * reads back as `2`); empty, or anything that isn't a count, is 0.
 */
function attemptsOn(issue: JiraStatusIssue): number {
	const value = issue.fields?.[JIRA_FIELDS.reAttempts];
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * True when the card's `RE Failed` is on or after its `Training Completed`, so
 * it already dates this exam's fail. Both are `YYYY-MM-DD`, which compare as
 * strings. Without a `Training Completed` there is nothing to tell an old fail
 * from this one, so it is false.
 */
function failDatedForThisExam(issue: JiraStatusIssue): boolean {
	const failed = issue.fields?.[JIRA_FIELDS.reFailed]?.trim();
	const trained = issue.fields?.[JIRA_FIELDS.trainingCompleted]?.trim();
	return !!failed && !!trained && failed >= trained;
}

/**
 * The fields a move calls for, and the value of each, with `today` the
 * facility day the move was seen.
 *
 * Driven by the move alone — not by who made it or how: a step taken in this
 * app and a card dragged on the board are stamped the same way. Values come
 * from the move and the card as just read, nothing else.
 *
 * - into In Training: `Teacher Assigned`, if empty
 * - to Removed or Withdrawn: `Removed`, if empty
 * - In Training → Rating Exam: `Recommended for RE`, if empty
 * - Rating Exam → Needs CATP: `RE Failed` (it holds the latest fail), unless
 *   the card's is already on or after `Training Completed`: the CTRS read-back
 *   writes the exam's session day before it moves the card, and a fail from an
 *   earlier attempt is always before the retraining's `Training Completed`
 * - Rating Exam → Audit or Needs CATP: `RE Attempts` + 1. Leaving Rating Exam
 *   for Removed or Withdrawn is not an attempt.
 * - Removed → any open stage: `Removal Reason` cleared, whatever it holds
 *   (the card isn't asked for it): the card is no longer removed.
 *
 * "If empty" keeps a date staff entered by hand, or the first of two arrivals
 * at the same status. The caller writes the result once per move, and each
 * move is reported once (`applyIssueMove()`), so the count never goes up twice
 * for one move.
 */
export function fieldsForMove(
	move: CardMove | null,
	issue: JiraStatusIssue,
	today: string
): MoveFields {
	const fields: MoveFields = {};
	if (!move || move.from === move.to) return fields;

	const empty = (field: 'teacherAssigned' | 'removed' | 'recommendedForRe') =>
		!issue.fields?.[JIRA_FIELDS[field]]?.trim();
	const fromExam = move.from === 'rating-exam';

	if (move.to === 'in-training' && empty('teacherAssigned')) {
		fields[JIRA_FIELDS.teacherAssigned] = today;
	}
	if ((move.to === 'removed' || move.to === 'withdrawn') && empty('removed')) {
		fields[JIRA_FIELDS.removed] = today;
	}
	if (move.from === 'in-training' && move.to === 'rating-exam' && empty('recommendedForRe')) {
		fields[JIRA_FIELDS.recommendedForRe] = today;
	}
	if (fromExam && move.to === 'needs-catp' && !failDatedForThisExam(issue)) {
		fields[JIRA_FIELDS.reFailed] = today;
	}
	if (fromExam && (move.to === 'needs-catp' || move.to === 'certification-update')) {
		fields[JIRA_FIELDS.reAttempts] = attemptsOn(issue) + 1;
	}
	if (move.from === 'removed' && isOpenEnrollmentStatus(move.to)) {
		fields[JIRA_FIELDS.removalReason] = null;
	}

	return fields;
}

/** The slice of a Jira issue we read. Everything is optional because Jira's JSON is not ours. */
export type JiraStatusIssue = {
	key: string;
	fields?: {
		status?: { name?: string | null } | null;
		[TEACHER_FIELD]?: { value?: string | null } | null;
		[RE_INSTRUCTOR_FIELD]?: { value?: string | null } | null;
		/** A textarea: Atlassian's document format from the REST API, plain text in a webhook. */
		[JIRA_FIELDS.availability]?: unknown;
		/** A select: Discord or Email. */
		[JIRA_FIELDS.notificationPreference]?: { id?: string | null } | null;
		/** Date only, "YYYY-MM-DD". */
		[JIRA_FIELDS.vatusaAssigned]?: string | null;
		[JIRA_FIELDS.vatusaCompleted]?: string | null;
		[JIRA_FIELDS.teacherAssigned]?: string | null;
		[JIRA_FIELDS.removed]?: string | null;
		[JIRA_FIELDS.recommendedForRe]?: string | null;
		[JIRA_FIELDS.reFailed]?: string | null;
		[JIRA_FIELDS.trainingCompleted]?: string | null;
		/** A number field. */
		[JIRA_FIELDS.reAttempts]?: number | null;
		/** Jira's last-updated time, e.g. "2026-09-23T10:32:53.283-0400". */
		updated?: string | null;
	} | null;
};

/**
 * Parse a Jira timestamp. Jira writes the offset without a colon (`-0400`),
 * which V8 happens to accept but ISO 8601's extended form does not require of
 * anything, so it is normalised rather than relied on.
 */
export function parseJiraTimestamp(value: string | null | undefined): Date | null {
	if (!value) return null;
	const date = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
	return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * True when `observedAt` describes an older state of the issue than the one
 * already applied, and so must not overwrite it.
 *
 * This is what makes delivery order irrelevant. Staff set Teacher and then
 * click Assign Teacher a couple of seconds later, so two deliveries land almost
 * together; without this, the Teacher edit (still Waitlist) could be written
 * after the transition and hide In Training until the next sweep. Found on
 * TRK-51 and TRK-52, 2026-09-23.
 *
 * Equal times are not stale: re-applying the same state is a no-op. An unknown
 * time on either side is let through rather than guessed at.
 */
export function isStale(appliedAt: Date | null, observedAt: Date | null): boolean {
	if (!appliedAt || !observedAt) return false;
	return observedAt.getTime() < appliedAt.getTime();
}

export type StatusUpdate = {
	status: EnrollmentStatus;
	teacher: string | null;
	reInstructor: string | null;
	/** What the card says, or null when it says nothing — which never erases ours. */
	availability: string | null;
	/** The card's contact option, or null when it has none we know — which never erases ours. */
	notificationPreference: NotificationPreference | null;
	vatusaAssignedOn: string | null;
	vatusaCompletedOn: string | null;
	/** The card's `Teacher Assigned`, or null while it is empty. */
	teacherAssignedOn: string | null;
	/** The card's `RE Failed`: the latest failed rating exam's day, or null while it is empty. */
	reFailedOn: string | null;
};

type AdfNode = { type?: string; text?: string; content?: AdfNode[] };

/**
 * A Jira textarea as plain text, or null when it is empty.
 *
 * REST v3 returns Atlassian's document format; a webhook body carries the same
 * field as a plain string. Paragraphs and line breaks become new lines, which
 * is all an availability note has.
 */
export function textareaText(value: unknown): string | null {
	if (typeof value === 'string') return value.trim() || null;
	if (!value || typeof value !== 'object') return null;

	const walk = (node: AdfNode): string => {
		if (node.type === 'text') return node.text ?? '';
		if (node.type === 'hardBreak') return '\n';
		const inner = (node.content ?? []).map(walk).join('');
		// Block nodes end a line; inline ones run on.
		return ['paragraph', 'heading', 'listItem', 'blockquote'].includes(node.type ?? '')
			? `${inner}\n`
			: inner;
	};

	return (
		walk(value as AdfNode)
			.replace(/\n{3,}/g, '\n\n')
			.trim() || null
	);
}

/** A Jira date field, or null for anything that is not a plain `YYYY-MM-DD`. */
function dateOnly(value: string | null | undefined): string | null {
	return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export type StatusResolution =
	| { action: 'update'; update: StatusUpdate }
	/** The issue's status is not one we know; leave the row alone and say so. */
	| { action: 'unknown-status'; statusName: string | null };

export function resolveStatusUpdate(issue: JiraStatusIssue): StatusResolution {
	const statusName = issue.fields?.status?.name ?? null;
	const status = mapJiraStatus(statusName);

	if (!status) return { action: 'unknown-status', statusName };

	return {
		action: 'update',
		update: {
			status,
			teacher: issue.fields?.[TEACHER_FIELD]?.value?.trim() || null,
			reInstructor: issue.fields?.[RE_INSTRUCTOR_FIELD]?.value?.trim() || null,
			availability: textareaText(issue.fields?.[JIRA_FIELDS.availability]),
			notificationPreference: notificationOf(issue.fields?.[JIRA_FIELDS.notificationPreference]),
			vatusaAssignedOn: dateOnly(issue.fields?.[JIRA_FIELDS.vatusaAssigned]),
			vatusaCompletedOn: dateOnly(issue.fields?.[JIRA_FIELDS.vatusaCompleted]),
			teacherAssignedOn: dateOnly(issue.fields?.[JIRA_FIELDS.teacherAssigned]),
			reFailedOn: dateOnly(issue.fields?.[JIRA_FIELDS.reFailed])
		}
	};
}
