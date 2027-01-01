/**
 * One way to seed a student and the teacher on their request. Test-only:
 * nothing in the app imports it. The people are made up.
 */
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { gradesheetsTable, type InsertGradesheet } from '$lib/db/schema/gradesheets';
import { rosterMembersTable } from '$lib/db/schema/roster';
import {
	teacherQualificationsTable,
	teachersTable,
	type InsertTeacher
} from '$lib/db/schema/teachers';
import { eq, type InferInsertModel } from 'drizzle-orm';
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
 * A student with a request: the student on the roster as an OBS, the teacher on the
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
					// An observer: the S-GC request's rating exam is theirs to sit.
					rating: 1,
					ratingShort: 'OBS',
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

/** A training admin, for `testSession(ADMIN, ['training:admin'])`. On no roster. */
export const ADMIN = { cid: '3000001', name: 'Pat Admin' };

/** A second teacher, who covers: not the one on the seeded request. */
export const COVER = { cid: '1000002', firstName: 'Kim', lastName: 'Cover', initials: 'CV' };

/**
 * `COVER` on the roster and on staff, qualified on S-GC as a teacher unless
 * `qualification` says otherwise (`null` for none). Returns identity's `users`
 * for them, to spread beside `seedStudent()`'s.
 */
export async function seedCover(
	db: Database,
	overrides: {
		initials?: string | null;
		teacher?: Partial<InsertTeacher>;
		qualification?: Partial<InsertQualification> | null;
	} = {}
) {
	const { initials = COVER.initials, teacher, qualification } = overrides;
	return seedStudent(db, {
		member: null,
		request: null,
		teacher: { ...teacher, cid: COVER.cid, initials },
		teacherMember: { firstName: COVER.firstName, lastName: COVER.lastName },
		qualification
	});
}

/** Change the seeded request (`req-1` unless another id is given). */
export function setRequest(db: Database, values: Partial<InsertEnrollment>, id = 'req-1') {
	return db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, id));
}

/** The request as the database holds it now (`req-1` unless another id is given). */
export async function requestOnFile(db: Database, id = 'req-1') {
	return (await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, id)))[0];
}

/** The second teacher of a pair: the same operating initials as `TEACHER`, a newer holder. */
export const NEWER_TEACHER = {
	cid: '1000003',
	firstName: 'Nia',
	lastName: 'Newer',
	initials: TEACHER.initials
};

/**
 * `seedStudent()` with two active teachers holding one pair of initials
 * (`TEACHER` and `NEWER_TEACHER`), the request naming that pair and holding
 * the newer one's CID (`teacherCid`; give `null` for a request holding none).
 * Identity's `users` holds both.
 */
export async function seedSharedPair(db: Database, request: Partial<InsertEnrollment> = {}) {
	const first = await seedStudent(db, {
		request: { teacherCid: NEWER_TEACHER.cid, ...request }
	});
	const second = await seedStudent(db, {
		member: null,
		request: null,
		teacher: { cid: NEWER_TEACHER.cid, initials: NEWER_TEACHER.initials },
		teacherMember: { firstName: NEWER_TEACHER.firstName, lastName: NEWER_TEACHER.lastName }
	});
	return { users: { ...first.users, ...second.users } };
}

/**
 * A gradesheet filed for the seeded student's request: X-GC-1, taught by the
 * seeded teacher in the classroom, its one line a grade at the third point
 * (the edition's minimum) on the plan's first task, passed, with X-GC-2 next.
 * Give a second one its own `id`.
 */
export async function seedGradesheet(db: Database, overrides: Partial<InsertGradesheet> = {}) {
	const at = new Date('2026-11-10T15:00:00Z');
	const sheet = {
		id: 'sheet-1',
		enrollmentId: 'req-1',
		cid: STUDENT.cid,
		course: 'S-GC',
		teacherCid: TEACHER.cid,
		lessonPlanId: 'plan-x-gc-1',
		planCode: 'X-GC-1',
		planTitle: 'Made-up lesson X-GC-1',
		editionId: 'x-gc-v1',
		editionNumber: 1,
		outline: [],
		lines: [
			{
				taskId: 'plan-x-gc-1-t1',
				number: '1.1',
				name: 'Issue a made-up clearance',
				required: true,
				mark: { position: 3, number: 3, label: 'Steady' },
				reason: null,
				comment: ''
			}
		],
		minimum: { position: 3, number: 3, label: 'Steady', description: '' },
		scaleName: 'Made-up Scale',
		scale: [],
		location: 'classroom',
		scenarioName: null,
		difficulty: null,
		position: 'ZID_GND',
		startedAt: at,
		durationMinutes: 60,
		generalComments: '',
		result: 'passed',
		nextLessonPlanId: 'plan-x-gc-2',
		nextPlanCode: 'X-GC-2',
		nextPlanTitle: 'Made-up lesson X-GC-2',
		filedAt: at,
		...overrides
	} satisfies InsertGradesheet;
	await db.insert(gradesheetsTable).values(sheet);
	return sheet;
}
