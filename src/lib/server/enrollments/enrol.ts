import type { Database } from '$lib/server/db';
import type { Enrollment } from '$lib/db/schema/enrollments';
import { findCourse } from '$lib/courses';
import { SITE_URL } from '$lib/config';
import { logOnRequest } from '$lib/server/activity';
import { issueUrl } from '$lib/server/jira/client';
import { notifyDirect, notifyInBackground } from '$lib/server/notify';
import { getEnrollment, submitEnrollment, type NewEnrollment } from './index';
import { newEnrollmentNotice } from './notices';
import { getStanding } from './own-standing';
import { recordEarlierVatusaPass } from './waitlist';

/**
 * What the student is sent when staff enrol them: who did it, in what, and
 * where they are.
 */
export function enrolledForYouMessage(input: { enrolledBy: string; course: string }) {
	const course = findCourse(input.course);
	const name = course ? `${course.name} (${course.code})` : input.course;
	return {
		title: `You have been enrolled in ${name}`,
		summary: `${input.enrolledBy} enrolled you in ${name} training, and you are on the waitlist.`,
		link: SITE_URL
	};
}

export type EnrolResult =
	| { ok: true; enrollment: Enrollment; filed: boolean }
	/** They already have a request open to them (`ownStanding()`): nothing was saved. */
	| { ok: false; open: Enrollment };

/**
 * File a request for a student: the one way `/`'s own action and staff's
 * `/waitlist/enroll` do it, so the two cannot differ.
 *
 * Their standing is read again here, on saving, by `ownStanding()`: a request
 * open to them (paused included, Audit not) refuses. Then the row, the card
 * (Jira down leaves it to be filed later), the earlier-VATUSA-pass check and the
 * training admins' notice. When staff enrol them (`enrolledBy`), the card and
 * the notice say who, and a student who chose Discord is messaged.
 *
 * What the caller checks first (placement, consolidation, the terms) is its own:
 * a student is held to them, staff are only warned.
 */
export async function enrol(
	db: Database,
	platform: App.Platform | undefined,
	input: NewEnrollment
): Promise<EnrolResult> {
	const { open } = await getStanding(db, input.cid);
	if (open) return { ok: false, open };

	const env: Partial<Env> | undefined = platform?.env;
	const { enrollment, filed } = await submitEnrollment(db, env, input);

	// Read back first, for the card's key if the filing went through.
	const saved = (await getEnrollment(db, enrollment.id)) ?? enrollment;
	await logOnRequest(db, saved, 'request.made');

	// Someone who has already passed the VATUSA exam this course needs is marked
	// as done with it now, rather than shown as waiting on it. Off the response
	// path: it is a call to VATUSA and one to Jira.
	platform?.ctx?.waitUntil(
		recordEarlierVatusaPass(db, env, saved).catch((err) =>
			console.error('[training-tools] earlier VATUSA pass check failed', saved.cid, err)
		)
	);
	notifyInBackground(
		platform,
		newEnrollmentNotice({
			name: saved.submittedName,
			cid: saved.cid,
			course: saved.course,
			teacher: null,
			examiner: null,
			issueKey: saved.jiraIssueKey,
			issueUrl: issueUrl(env?.JIRA_BASE_URL, saved.jiraIssueKey),
			rating: saved.submittedRating,
			availability: saved.availability,
			notificationPreference: saved.notificationPreference,
			enrolledBy: saved.enrolledBy
		})
	);
	if (saved.enrolledBy && saved.notificationPreference === 'discord') {
		platform?.ctx?.waitUntil(
			notifyDirect(
				env,
				saved.cid,
				enrolledForYouMessage({ enrolledBy: saved.enrolledBy, course: saved.course })
			)
		);
	}

	return { ok: true, enrollment: saved, filed };
}
