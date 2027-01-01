/**
 * `/admin/audit`'s rules for one waiting request, client-safe and pure so they
 * are tested without a browser: what its warning says, when its button may
 * post, what completing asks, and what the student now holds.
 */
import type { CredentialKind } from '@indy-center/centerline-svelte';
import { enrollmentPagePath } from '$lib/card-page';
import { findCredential } from '$lib/certifications';
import { courseName } from '$lib/courses';
import { CRON_INTERVAL_MINUTES } from '$lib/job-health';

/** What the rules read off a row of the page's load. */
export type AuditRow = {
	id: string;
	/** The fields the card lacks, when that is why nothing has been applied. */
	missing: string[];
	/** Null until the course's certification has been applied. */
	appliedAt: Date | null;
};

/** Why the row can't be completed yet, or null once it can. */
export function auditWarning(row: AuditRow): string | null {
	if (row.missing.length > 0) {
		return `On hold: the card is missing ${row.missing.join(', ')}, so no certification has been applied. Fill it in on the card, or move the card back if it is here by mistake. It is checked again every ${CRON_INTERVAL_MINUTES} minutes.`;
	}
	if (!row.appliedAt) {
		return `The certification for this course has not been applied yet. It is retried every ${CRON_INTERVAL_MINUTES} minutes, and the audit can be completed once it has.`;
	}
	return null;
}

/**
 * Whether "Audit complete" may post: not before the certification is applied,
 * and not while another row's is posting (`busyId`).
 */
export function mayComplete(row: AuditRow, busyId: string | null): boolean {
	return row.appliedAt !== null && (busyId === null || busyId === row.id);
}

/** What "Audit complete" asks first. Not a danger: the board can undo it. */
export function auditConfirmation(name: string) {
	return {
		title: `Audit complete for ${name}?`,
		message: 'This moves the card to Completed and closes the request.',
		confirmLabel: 'Complete audit'
	};
}

/** A row of the page's load, as `auditRowView` reads it. */
export type AuditRequest = AuditRow & {
	cid: string;
	issueKey: string | null;
	course: string;
	teacher: string | null;
	examiner: string | null;
	certification: string | null;
	endorsements: string[];
};

/** What the table and the list show for one request. */
export function auditRowView(request: AuditRequest) {
	return {
		/** No card, no key and no link. */
		cardKey: request.issueKey,
		cardHref: request.issueKey ? enrollmentPagePath(request.cid, request.issueKey) : null,
		courseName: courseName(request.course),
		taughtBy: request.teacher ?? '—',
		/** Null when unset: the list leaves "examined by" out, the table shows "—". */
		examinedBy: request.examiner,
		holds: nowHolds(request.certification, request.endorsements),
		/** "no certification", before any endorsements. */
		noCertification: request.certification === null,
		/** Null until applied: the table says "Not yet", the list leaves its line out. */
		appliedAt: request.appliedAt,
		warning: auditWarning(request)
	};
}

/** One credential as `Credential` draws it. */
export type HeldCredential = { code: string; name: string | null; kind: CredentialKind };

/** The highest certification, then each endorsement in the order given. */
export function nowHolds(certification: string | null, endorsements: string[]): HeldCredential[] {
	const credential = (code: string, kind: CredentialKind): HeldCredential => ({
		code,
		name: findCredential(code)?.name ?? null,
		kind
	});
	return [
		...(certification ? [credential(certification, 'certification')] : []),
		...endorsements.map((code) => credential(code, 'endorsement'))
	];
}
