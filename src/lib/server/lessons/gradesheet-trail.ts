import type { Gradesheet } from '$lib/db/schema/gradesheets';
import { enrollmentPagePath } from '$lib/card-page';
import type { Database } from '$lib/server/db';
import type { Session } from '$lib/user';
import { getEnrollment } from '$lib/server/enrollments';
import { mayOpenRequestPage } from '$lib/server/enrollments/student-actions';
import { getPeople } from '$lib/server/roster';
import { mayOpenStudentPage } from '$lib/server/student-page';
import { canEditCertifications } from '$lib/utils/permissions';

/** One crumb; a null `href` is a page the viewer may not open, shown as text. */
export type TrailCrumb = { href: string | null; label: string };

/**
 * The trail above a gradesheet and its Correct page. The student's own:
 * Your training › Training records › {lesson plan}. Anyone else's: the link
 * the header marks (Students for whoever has it, else Teach), the student, the
 * request (course and Jira key, a link only where `mayOpenRequestPage` lets the
 * viewer in; left out when the request has no card), then the lesson plan,
 * which links to the gradesheet when Correct follows it.
 */
export async function gradesheetTrail(
	db: Database,
	session: Session,
	sheet: Pick<Gradesheet, 'id' | 'cid' | 'enrollmentId' | 'planCode'>,
	options: { correct?: boolean } = {}
): Promise<TrailCrumb[]> {
	const here = `/gradesheets/${sheet.id}`;
	const plan: TrailCrumb = { href: here, label: sheet.planCode };
	const tail: TrailCrumb[] = options.correct
		? [plan, { href: `${here}/correct`, label: 'Correct' }]
		: [plan];

	if (sheet.cid === session.user.cid) {
		return [
			{ href: '/', label: 'Your training' },
			{ href: '/records', label: 'Training records' },
			...tail
		];
	}

	const [people, request, studentPage] = await Promise.all([
		getPeople(db),
		getEnrollment(db, sheet.enrollmentId),
		mayOpenStudentPage(db, session, sheet.cid)
	]);
	const requestCrumb: TrailCrumb[] =
		request && request.jiraIssueKey
			? [
					{
						href: (await mayOpenRequestPage(db, session, request))
							? enrollmentPagePath(sheet.cid, request.jiraIssueKey)
							: null,
						label: `${request.course}, ${request.jiraIssueKey}`
					}
				]
			: [];

	return [
		canEditCertifications(session.roles)
			? { href: '/students', label: 'Students' }
			: { href: '/teach', label: 'Teach' },
		{
			href: studentPage ? `/students/${encodeURIComponent(sheet.cid)}` : null,
			label: people.get(sheet.cid)?.name ?? request?.submittedName ?? sheet.cid
		},
		...requestCrumb,
		...tail
	];
}
