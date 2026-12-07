import { desc, eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import { enrollmentPagePath, requestRecordsPath } from '$lib/card-page';
import { requestTimeline } from '$lib/server/enrollment-page';
import { findCourse } from '$lib/courses';
import {
	CERTIFICATIONS,
	ENDORSEMENTS,
	canHold,
	findCredential,
	highestCertification,
	requirementText
} from '$lib/certifications';
import { mayOpenRequest, teacherNamed } from '$lib/teachers';
import { canEditCertifications, canManageTeachers, isTrainingAdmin } from '$lib/utils/permissions';
import { getHeldCredentials } from '$lib/server/certifications';
import { getPeople, getRosterMember, namesFor } from '$lib/server/roster';
import {
	getActiveTeacher,
	getCurrentQualifications,
	readTeachers,
	type IdentityReads
} from '$lib/server/teachers';
import { getTimeline } from '$lib/server/timeline';
import { maySeeComments } from '$lib/server/comments';

type Session = NonNullable<App.Locals['session']>;

/** What the header says the person is here. */
export type Membership = 'Home controller' | 'Visiting controller' | 'Not on the roster';

/** One of the student's requests, as the Enrollments panel lists it. */
export type StudentEnrollment = {
	course: string;
	courseName: string;
	status: string;
	/** The teacher's name, or the card's value when it is nobody we know. */
	teacher: string | null;
	requestedAt: Date;
	/** The request's own page, for a viewer who may open it. */
	href: string | null;
};

/** Every request a controller has made, newest first, withdrawn and closed ones too. */
export async function getStudentRequests(db: Database, cid: string): Promise<Enrollment[]> {
	return db
		.select()
		.from(enrollmentsTable)
		.where(eq(enrollmentsTable.cid, cid))
		.orderBy(desc(enrollmentsTable.createdAt), desc(enrollmentsTable.id));
}

/**
 * Who may open a request on this page: training admins any with a card; a
 * teacher one they may teach (`mayOpenRequest`); certification staff none.
 * Null for someone who may not see the student at all.
 */
async function viewerOf(db: Database, session: Session, cid: string, requests: Enrollment[]) {
	if (canEditCertifications(session.roles)) {
		const admin = isTrainingAdmin(session.roles);
		return { kind: 'staff' as const, mayOpen: () => admin };
	}

	if (session.user.cid === cid) return null;
	const teacher = await getActiveTeacher(db, session.user.cid);
	if (!teacher) return null;

	const levels = new Map(
		(await getCurrentQualifications(db, teacher.cid)).map((row) => [row.code, row.level])
	);
	const mayOpen = (request: Enrollment) => mayOpenRequest(request, teacher, levels);
	return requests.some(mayOpen) ? { kind: 'teacher' as const, mayOpen } : null;
}

/** The student's rows and the viewer's kind, or null where the page is a 404 for them. */
async function openStudent(db: Database, session: Session, cid: string) {
	const [member, requests] = await Promise.all([
		getRosterMember(db, cid),
		getStudentRequests(db, cid)
	]);
	if (!member && requests.length === 0) return null;

	const viewer = await viewerOf(db, session, cid, requests);
	return viewer ? { member, requests, viewer } : null;
}

/** Whether this viewer may open the page: what its load and its actions both ask. */
export async function mayOpenStudentPage(
	db: Database,
	session: Session,
	cid: string
): Promise<boolean> {
	return (await openStudent(db, session, cid)) !== null;
}

/**
 * Everything `/students/[cid]` shows to this viewer, or null where it is a 404:
 * nobody by that CID on the roster or with a request, or a viewer who may not
 * see them. Certification staff and training admins see everything; a teacher
 * who may open one of their requests sees no email and no controls, and has
 * what the student holds instead.
 */
export async function readStudentPage(
	db: Database,
	reads: IdentityReads,
	session: Session,
	cid: string,
	/** For each request's timeline: the Worker's settings (the CMS, VATUSA) and the time. */
	{ env, now = new Date() }: { env?: Partial<Env>; now?: Date } = {}
) {
	const opened = await openStudent(db, session, cid);
	if (!opened) return null;
	const { member, requests, viewer } = opened;
	const staff = viewer.kind === 'staff';
	// The comments' own rule: not for the controller they are about.
	const comments = maySeeComments(session.user.cid, cid);

	const [held, timeline, people, teachers, teacherRow] = await Promise.all([
		getHeldCredentials(db, cid),
		// A placing's reason is a training admin's to read.
		getTimeline(db, cid, {
			comments,
			reasons: isTrainingAdmin(session.roles),
			// A failed rating exam stays in their history once its request closes.
			examFails: requests.flatMap(({ course, reFailedOn }) =>
				reFailedOn ? [{ course, reFailedOn }] : []
			)
		}),
		getPeople(db),
		// Identity is asked only when a card names a teacher.
		requests.some((request) => request.teacher)
			? readTeachers(db, reads).then((read) => read.teachers)
			: Promise.resolve([]),
		canManageTeachers(session.roles)
			? db.query.teachersTable.findFirst({ where: eq(teachersTable.cid, cid) })
			: Promise.resolve(undefined)
	]);

	const person = people.get(cid);
	const newest = requests[0];
	const heldCodes = held.map((row) => row.code);
	const certification = highestCertification(heldCodes)?.code ?? null;

	const teacherName = (request: Pick<Enrollment, 'teacher' | 'teacherCid'>) => {
		if (!request.teacher) return null;
		const teacher = teacherNamed(request, 'teacher', teachers);
		return (teacher && people.get(teacher.cid)?.name) || request.teacher;
	};

	const enrollments: StudentEnrollment[] = requests.map((request) => ({
		course: request.course,
		courseName: findCourse(request.course)?.name ?? request.course,
		status: request.status,
		teacher: teacherName(request),
		requestedAt: request.createdAt,
		href:
			request.jiraIssueKey && viewer.mayOpen(request)
				? enrollmentPagePath(cid, request.jiraIssueKey)
				: null
	}));

	// Each request the viewer may open, as its own page's Timeline panel draws it, newest first.
	const requestTimelines = await Promise.all(
		requests
			.filter((request) => request.jiraIssueKey && viewer.mayOpen(request))
			.map(async (request) => {
				const examiner = teacherNamed(request, 'examiner', teachers);
				return {
					key: request.jiraIssueKey!,
					course: findCourse(request.course)?.label ?? request.course,
					status: request.status,
					href: enrollmentPagePath(cid, request.jiraIssueKey!),
					records: requestRecordsPath(cid, request.jiraIssueKey!),
					steps: await requestTimeline(
						db,
						env,
						request,
						session,
						request.reInstructor
							? (examiner && people.get(examiner.cid)?.name) || request.reInstructor
							: null,
						now
					)
				};
			})
	);

	const about: Membership = !member
		? 'Not on the roster'
		: member.membership === 'home'
			? 'Home controller'
			: 'Visiting controller';

	const common = {
		viewer: viewer.kind,
		person: {
			cid,
			name: member
				? `${member.firstName} ${member.lastName}`.trim()
				: (person?.name ?? newest.submittedName),
			rating: member?.ratingShort ?? person?.ratingShort ?? newest?.submittedRating ?? null,
			about,
			// Arrives from identity at sign-in. Staff only.
			...(staff ? { email: member?.email ?? null } : {})
		},
		// A teachers row, current or former, for someone who may open `/teachers/[cid]`.
		teacherPage: Boolean(teacherRow),
		enrollments,
		/** The timeline of each request the viewer may open (`requestTimeline()`), newest first. */
		requestTimelines,
		// Certifications, roster moves and teaching history, in one list.
		timeline,
		// Whether the timeline takes comments; the entries are already in it.
		comments,
		names: namesFor(
			timeline.map((entry) => entry.actor),
			people
		)
	};

	if (!staff) {
		return {
			...common,
			holds: {
				certification,
				endorsements: heldCodes
					.filter((code) => findCredential(code)?.kind === 'endorsement')
					.sort()
			}
		};
	}

	return {
		...common,
		holds: null,
		certification,
		// Anything needing a TA's eye: an arrival whose rating was inferred.
		needsReview: held.some((row) => row.needsReview),
		certifications: CERTIFICATIONS.map((credential) => ({
			code: credential.code,
			name: credential.name,
			description: credential.description
		})),
		endorsements: ENDORSEMENTS.map((credential) => ({
			code: credential.code,
			name: credential.name,
			description: credential.description,
			held: heldCodes.includes(credential.code),
			// Enforced for a grant by `toggleEndorsement()`: one already held can
			// always be removed.
			eligible: canHold(credential.code, heldCodes),
			requires: requirementText(credential.code)
		}))
	};
}
