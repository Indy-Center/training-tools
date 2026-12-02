import type { Database } from '$lib/server/db';
import { CLOSED_ENROLLMENT_STATUSES } from '$lib/db/schema/enrollments';
import { findCourse } from '$lib/courses';
import { notificationLabel } from '$lib/enrollment-status';
import { findTeacher } from '$lib/teachers';
import { getEnrollmentByIssueKey, loadCardPage } from '$lib/server/enrollments/card-page';
import { stageChoices } from '$lib/server/enrollments/edit-card';
import { getWaitlistSheet } from '$lib/server/enrollments/waitlist';
import { getPeople } from '$lib/server/roster';
import { readTeachers, type IdentityReads } from '$lib/server/teachers';
import { narrowToRequest, readRecordsPanel } from '$lib/server/training-records';

/**
 * Everything `/students/[cid]/enrollments/[key]` shows: one request, its TRK
 * card read live, its training records, and staff's actions on it while it is
 * open. Null where the page is a 404: no request filed as `key`, or one that
 * isn't this controller's. Who may open it is the route's to check.
 */
export async function readEnrollmentPage(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads,
	cid: string,
	key: string,
	now: Date
) {
	const enrollment = await getEnrollmentByIssueKey(db, key);
	if (!enrollment || enrollment.cid !== cid) return null;

	const closed = (CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(enrollment.status);
	const [card, people, teachers, sheet, records] = await Promise.all([
		loadCardPage(db, env, enrollment),
		getPeople(db),
		// Identity is asked only when the card names someone.
		enrollment.teacher || enrollment.reInstructor
			? readTeachers(db, reads).then((read) => read.teachers)
			: Promise.resolve([]),
		// Staff's actions are the sheet's, on a request the sheet lists.
		closed ? Promise.resolve([]) : getWaitlistSheet(db, reads, env?.JIRA_BASE_URL),
		readRecordsPanel(db, env, cid, { otherFacilities: false, now })
	]);

	/** A board value (initials, or `VATUSA`) as the teacher's name, or as it is. */
	const nameOf = (value: string | null) => {
		if (!value) return null;
		const teacher = findTeacher(value, teachers);
		return (teacher && people.get(teacher.cid)?.name) || value;
	};
	const narrowed = records.readable ? narrowToRequest(records.records, enrollment, now) : null;

	return {
		person: { cid, name: card.enrollment.name },
		request: {
			id: enrollment.id,
			key,
			course: enrollment.course,
			courseName: findCourse(enrollment.course)?.name ?? enrollment.course,
			status: enrollment.status,
			closed,
			teacher: nameOf(enrollment.teacher),
			examiner: nameOf(enrollment.reInstructor),
			requestedAt: enrollment.createdAt,
			since: enrollment.statusSince,
			// Only on an open request.
			availability: closed ? null : enrollment.availability,
			contact: closed ? null : notificationLabel(enrollment.notificationPreference)
		},
		/** The fields a held card lacks, as labels; empty when not held. */
		hold: card.hold,
		jiraUrl: card.jiraUrl,
		/** The card as Jira has it now; null when it couldn't be read (`jiraError`). */
		card: card.card,
		jiraError: card.jiraError,
		// Enrollment details' choices: the card's stage and each move but
		// Completed, and RE Instructor's options.
		stages: card.card ? stageChoices(card.card.status, card.transitions) : [],
		examiners: card.examiners,
		/**
		 * The request as `/waitlist`'s sheet has it, for its actions; null when it
		 * is closed or at Audit (decisions/0050), where there are none.
		 */
		row: sheet.find((row) => row.id === enrollment.id) ?? null,
		vatusaKeySet: Boolean(env?.VATUSA_API_KEY?.trim()),
		/** Null: VATUSA can't be read. */
		records: narrowed?.records ?? null,
		lead: narrowed?.lead ?? null
	};
}
