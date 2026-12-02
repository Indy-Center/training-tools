/**
 * One way to seed a student and the teacher on their request. Test-only:
 * nothing in the app imports it. The people are made up.
 */
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import {
	teacherQualificationsTable,
	teachersTable,
	type InsertTeacher
} from '$lib/db/schema/teachers';
import type { InferInsertModel } from 'drizzle-orm';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { CREDENTIAL_CODES } from '$lib/certifications';
import { usersWithInitials, type Reply } from './identity';

type InsertMember = InferInsertModel<typeof rosterMembersTable>;
type InsertQualification = InferInsertModel<typeof teacherQualificationsTable>;

/** The student, the teacher and their initials when a seed leaves them out. */
export const STUDENT = { cid: '1000100', firstName: 'Jo', lastName: 'Rivera' } as const;
export const TEACHER = { cid: '1000001', firstName: 'Sam', lastName: 'Teacher', initials: 'ST' };

/** A home controller on the roster mirror. */
export function rosterMember(overrides: Partial<InsertMember> & { cid: string }): InsertMember {
	return {
		firstName: 'Pat',
		lastName: 'Example',
		rating: 2,
		ratingShort: 'S1',
		membership: 'home',
		facility: 'ZID',
		isHomeController: true,
		data: {} as VatusaRosterMember,
		...overrides
	};
}

/**
 * A student with a request: the student on the roster, the teacher on the
 * roster and on staff, the teacher's qualification on the request's course,
 * and the request (`req-1`, card `TRK-1`, In Training, taught by `ST`); no
 * qualification for Custom Training unless one is given. Each
 * takes overrides; `null` leaves that row out. The teacher's rows are skipped
 * when already there, so a second student can share a teacher; give a second
 * request its own `id` and `jiraIssueKey`.
 *
 * Identity holds the initials, not the database: `users` is identity's answer
 * for the teacher, for `fakeIdentity({ users })`.
 */
export async function seedStudent(
	db: Database,
	overrides: {
		member?: Partial<InsertMember> | null;
		teacher?: (Partial<InsertTeacher> & { initials?: string | null }) | null;
		teacherMember?: Partial<InsertMember> | null;
		qualification?: Partial<InsertQualification> | null;
		request?: Partial<InsertEnrollment> | null;
	} = {}
) {
	const { initials = TEACHER.initials, ...teacherRow } = overrides.teacher ?? {};
	const teacherCid = teacherRow.cid ?? TEACHER.cid;

	const member =
		overrides.member === null
			? null
			: rosterMember({
					cid: STUDENT.cid,
					firstName: STUDENT.firstName,
					lastName: STUDENT.lastName,
					...overrides.member
				});
	const request =
		overrides.request === null
			? null
			: ({
					id: 'req-1',
					cid: member?.cid ?? STUDENT.cid,
					course: 'S-GC',
					status: 'in-training',
					teacher: initials,
					submittedName: member ? `${member.firstName} ${member.lastName}` : 'Jo Rivera',
					jiraIssueKey: 'TRK-1',
					...overrides.request
				} satisfies InsertEnrollment);
	const teacher =
		overrides.teacher === null
			? null
			: ({ roles: ['MTR'], ...teacherRow, cid: teacherCid } satisfies InsertTeacher);
	const teacherMember =
		overrides.teacher === null || overrides.teacherMember === null
			? null
			: rosterMember({
					cid: teacherCid,
					firstName: TEACHER.firstName,
					lastName: TEACHER.lastName,
					rating: 5,
					ratingShort: 'C1',
					...overrides.teacherMember
				});
	// Custom Training is no credential, so it has no qualification of its own.
	const course = request?.course ?? 'S-GC';
	const code = overrides.qualification?.code ?? CREDENTIAL_CODES.find((c) => c === course);
	const qualification =
		overrides.teacher === null || overrides.qualification === null || !code
			? null
			: ({
					id: `qual-${teacherCid}-${code}`,
					cid: teacherCid,
					level: 'teacher',
					basis: 'manual',
					...overrides.qualification,
					code
				} satisfies InsertQualification);

	if (member) await db.insert(rosterMembersTable).values(member);
	if (teacherMember) {
		await db.insert(rosterMembersTable).values(teacherMember).onConflictDoNothing();
	}
	if (teacher) await db.insert(teachersTable).values(teacher).onConflictDoNothing();
	if (qualification) {
		await db.insert(teacherQualificationsTable).values(qualification).onConflictDoNothing();
	}
	if (request) await db.insert(enrollmentsTable).values(request);

	const users: Record<string, Reply> = teacher
		? usersWithInitials({ [teacher.cid]: initials })
		: {};
	return { member, teacher, teacherMember, qualification, request, users };
}
