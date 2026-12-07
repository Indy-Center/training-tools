import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { logOnRequest } from '$lib/server/activity';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { lessonDraftsTable } from '$lib/db/schema/lessons';
import { keepsWrittenCourse } from '$lib/course-change';
import { isOpenToStudent } from '$lib/own-standing';
import { FACILITY_ID } from '$lib/config';
import { COURSES, findCourse } from '$lib/courses';
import { CLOSED_ENROLLMENT_STATUSES } from '$lib/db/schema/enrollments';
import { resolveJiraConfig } from '$lib/server/jira/client';
import { transitionIssueToStatus, WITHDRAWN_STATUS } from '$lib/server/jira/enrollment';
import { JIRA_FIELDS, REMOVAL_REASONS, type AdminRemovalReason } from '$lib/server/jira/fields';
import {
	findSelectOption,
	REMOVED_STATUS,
	toFacilityDate,
	updateIssueFields
} from '$lib/server/jira/progress';
import { TEACHER_FIELD } from '$lib/server/jira/status';
import { getPeople, getRosterDiscordIds, getRosterEmails } from '$lib/server/roster';
import {
	assignmentsFor,
	getAllCurrentQualifications,
	getAssignedEnrollments,
	identityReads,
	readTeachers,
	requireTeachers,
	teacherLabel,
	type IdentityReads
} from '$lib/server/teachers';
import {
	enrollInAcademyCourse,
	fetchAcademyCourseIds,
	fetchAcademyTranscript,
	VatusaError
} from '$lib/server/vatusa';
import {
	isTheirs,
	slotSummary,
	teachRefusal,
	teacherNamed,
	type TeachRefusal
} from '$lib/teachers';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { academyExamFor, firstPass, pickAcademyAssigner, teacherGate } from '$lib/vatusa-academy';
import { staffOffers } from '$lib/staff-actions';
import {
	SHEET_STATUSES,
	type LeftRosterRow,
	type SheetStatus,
	type TeacherChoice,
	type WaitlistRow
} from '$lib/waitlist';
import { note, onCard, type CardWrite, type FlowResult } from './completion';
import { holdTeacherCid } from './held-cids';
import { inRestoreWindow } from './restore-window';
import { syncEnrollmentIssue } from './status-sync';

/**
 * The waitlist as staff work it: everyone waiting, the VATUSA written course
 * each needs, and the step that takes them off it — assigning a teacher.
 *
 * Like the end-of-course steps, **Jira is still the authority**. Each step
 * writes to the card and then reads it back onto our row; nothing is set here
 * that Jira did not accept.
 *
 * See `$lib/vatusa-academy.ts` for the rules.
 */

/** TRK's status for someone with a teacher. Matched by name, like every transition. */
const IN_TRAINING_STATUS = 'In Training';

/**
 * Every request staff are still working, by course, then by how far along it
 * is, then by how long they have waited.
 *
 * While identity can't be asked for a teacher's initials they are listed
 * without them, and a card naming them shows its value as it is.
 *
 * `lessons`, where given, reads each row's lesson and Change next lesson's
 * choices (`staffLessons()`) and, optionally, Place's (`staffPlacing()`);
 * without it every row shows its status.
 */
export async function getWaitlistSheet(
	db: Database,
	reads: IdentityReads,
	lessons?: (
		enrollment: Enrollment
	) => Promise<Pick<WaitlistRow, 'lesson' | 'choices'> & Partial<Pick<WaitlistRow, 'place'>>>
): Promise<WaitlistRow[]> {
	const [waiting, people, { teachers }, levels, assigned, emails, discordIds, away] =
		await Promise.all([
			db
				.select()
				.from(enrollmentsTable)
				.where(
					and(
						inArray(enrollmentsTable.status, [...SHEET_STATUSES]),
						isNull(enrollmentsTable.withdrawnAt)
					)
				)
				.orderBy(asc(enrollmentsTable.createdAt)),
			getPeople(db),
			readTeachers(db, reads),
			getAllCurrentQualifications(db),
			getAssignedEnrollments(db),
			getRosterEmails(db),
			getRosterDiscordIds(db),
			// Off the home roster, and so on the clock for a roster removal.
			db
				.select({ cid: rosterMembersTable.cid })
				.from(rosterMembersTable)
				.where(isNotNull(rosterMembersTable.leftHomeAt))
				.then((rows) => new Set(rows.map((row) => row.cid)))
		]);

	/** Who may be given a student on this course (`teachRefusal`), most open slots first. */
	const choicesFor = (course: string, studentCid: string): TeacherChoice[] =>
		teachers
			.filter(
				(teacher) =>
					teachRefusal({ cid: studentCid, course }, teacher, levels.get(teacher.cid)) === null
			)
			.map((teacher) => ({
				cid: teacher.cid,
				label: teacherLabel(teacher, people.get(teacher.cid)),
				slots: slotSummary({
					status: teacher.status,
					studentSlots: teacher.studentSlots,
					inTraining: assignmentsFor(teacher, assigned).inTraining
				})
			}))
			.sort(
				(a, b) =>
					(b.slots.available ?? -1) - (a.slots.available ?? -1) || a.label.localeCompare(b.label)
			);

	/** A board value (initials, or a CID) as the person it stands for: the request's held CID's where it has one. */
	const assigneeName = (
		value: string | null,
		match: (typeof teachers)[number] | null
	): string | null => {
		if (!value) return null;
		return match ? teacherLabel(match, people.get(match.cid)) : value;
	};

	const seen = new Map<string, number>();
	const order = (status: string) => (SHEET_STATUSES as readonly string[]).indexOf(status);
	// The catalogue is already in the order the courses are taken, so its index
	// is the sequence. Anything not in it goes last.
	const sequence = (course: string) => {
		const index = COURSES.findIndex((candidate) => candidate.code === course);
		return index === -1 ? COURSES.length : index;
	};

	const rows = waiting.map((enrollment): WaitlistRow => {
		const waitingNow = enrollment.status === 'waitlist';
		let position: number | null = null;
		if (waitingNow) {
			position = (seen.get(enrollment.course) ?? 0) + 1;
			seen.set(enrollment.course, position);
		}
		const person = people.get(enrollment.cid);
		const assigned = teacherNamed(enrollment, 'teacher', teachers);

		return {
			id: enrollment.id,
			status: enrollment.status as SheetStatus,
			teacher: assigneeName(enrollment.teacher, assigned),
			teacherCid: assigned?.cid ?? null,
			examiner: assigneeName(
				enrollment.reInstructor,
				teacherNamed(enrollment, 'examiner', teachers)
			),
			cid: enrollment.cid,
			name: person?.name ?? enrollment.submittedName,
			ratingShort: person?.ratingShort ?? enrollment.submittedRating,
			course: enrollment.course,
			courseName: findCourse(enrollment.course)?.name ?? enrollment.course,
			position,
			waitlistedAt: enrollment.createdAt,
			availability: enrollment.availability,
			notificationPreference: enrollment.notificationPreference,
			// Only where it is how they asked to be reached.
			contactEmail:
				enrollment.notificationPreference === 'email' ? (emails.get(enrollment.cid) ?? null) : null,
			contactDiscordId:
				enrollment.notificationPreference === 'discord'
					? (discordIds.get(enrollment.cid) ?? null)
					: null,
			exam: academyExamFor(enrollment.course),
			vatusaAssignedOn: enrollment.vatusaAssignedOn,
			vatusaCompletedOn: enrollment.vatusaCompletedOn,
			placed: enrollment.placedAt !== null,
			editionKept: enrollment.editionId !== null,
			gate: teacherGate(enrollment),
			issueKey: enrollment.jiraIssueKey,
			teachers: choicesFor(enrollment.course, enrollment.cid),
			mayKeepInLine:
				away.has(enrollment.cid) &&
				enrollment.keptInLineAt === null &&
				enrollment.rosterRemovedAt === null,
			keptInLineBy: keptInLineLabel(enrollment, people),
			offers: staffOffers(enrollment),
			lesson: null,
			choices: [],
			place: null
		};
	});

	const read = lessons
		? await Promise.all(
				rows.map(async (row, index) => ({ ...row, ...(await lessons(waiting[index])) }))
			)
		: rows;
	return read.sort(
		(a, b) =>
			sequence(a.course) - sequence(b.course) ||
			order(a.status) - order(b.status) ||
			a.waitlistedAt.getTime() - b.waitlistedAt.getTime()
	);
}

/** "Kept in line by <admin | the board>", as the sheet labels it: the name, or null when not kept. */
function keptInLineLabel(
	enrollment: Pick<Enrollment, 'keptInLineAt' | 'keptInLineBy'>,
	people: Map<string, { name: string }>
): string | null {
	if (!enrollment.keptInLineAt) return null;
	if (!enrollment.keptInLineBy) return 'the board';
	return people.get(enrollment.keptInLineBy)?.name ?? enrollment.keptInLineBy;
}

/**
 * The sheet's **Left the roster** group: every request in its restore window,
 * soonest `restore_by` first. A request closed for good is not in it.
 */
export async function getLeftTheRoster(
	db: Database,
	reads: IdentityReads
): Promise<LeftRosterRow[]> {
	const [requests, people, { teachers }] = await Promise.all([
		db
			.select()
			.from(enrollmentsTable)
			.where(inRestoreWindow())
			.orderBy(asc(enrollmentsTable.restoreBy), asc(enrollmentsTable.createdAt)),
		getPeople(db),
		readTeachers(db, reads)
	]);
	if (requests.length === 0) return [];

	const teacherName = (request: Pick<Enrollment, 'teacher' | 'teacherCid'>): string | null => {
		if (!request.teacher) return null;
		const match = teacherNamed(request, 'teacher', teachers);
		return match ? teacherLabel(match, people.get(match.cid)) : request.teacher;
	};

	return requests.map((request) => ({
		id: request.id,
		cid: request.cid,
		name: people.get(request.cid)?.name ?? request.submittedName,
		course: request.course,
		courseName: findCourse(request.course)?.name ?? request.course,
		from: request.rosterRemovedFrom!,
		teacher: teacherName(request),
		leftHomeOn: toFacilityDate(request.leftHomeAt!),
		restoreBy: toFacilityDate(request.restoreBy!),
		issueKey: request.jiraIssueKey
	}));
}

/** Who VATUSA records as assigning a course: our TA, or the ATM when there is none. */
async function findAcademyAssigner(db: Database): Promise<string | null> {
	const rows = await db
		.select({ cid: rosterMembersTable.cid, data: rosterMembersTable.data })
		.from(rosterMembersTable)
		.where(and(isNull(rosterMembersTable.removedAt), eq(rosterMembersTable.membership, 'home')));

	return pickAcademyAssigner(
		rows.map((row) => ({ cid: row.cid, roles: (row.data as VatusaRosterMember).roles ?? [] })),
		FACILITY_ID
	);
}

function vatusaKey(env: Partial<Env> | undefined): string | null {
	return env?.VATUSA_API_KEY?.trim() || null;
}

/**
 * When this student first passed the written exam their course needs, or null
 * when they have not — or when it cannot be found out: no API key, no exam for
 * the course, or VATUSA not answering. A failed read is not a "no", so callers
 * treat null as "carry on as before", never as proof they still have it to do.
 */
async function earlierPass(
	env: Partial<Env> | undefined,
	enrollment: Pick<Enrollment, 'cid' | 'course'>
): Promise<Date | null> {
	const exam = academyExamFor(enrollment.course);
	const key = vatusaKey(env);
	if (!exam || !key) return null;

	try {
		return firstPass((await fetchAcademyTranscript(key, enrollment.cid))[exam]);
	} catch (err) {
		console.error(
			'[training-tools] VATUSA transcript check failed',
			enrollment.cid,
			err instanceof VatusaError ? err.message : err
		);
		return null;
	}
}

/**
 * Date the card as completed for someone who had already passed the exam
 * before they asked for this course: for another facility, or on an earlier
 * request. Run when a request is filed, so they never show as waiting on a
 * course they have done. Returns the day they passed, or null when nothing was
 * recorded.
 */
export async function recordEarlierVatusaPass(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment
): Promise<Date | null> {
	if (enrollment.vatusaCompletedOn || !enrollment.jiraIssueKey) return null;

	const passed = await earlierPass(env, enrollment);
	if (!passed) return null;

	const result = await completeVatusaCourse(db, env, enrollment, null, passed);
	return result.ok ? passed : null;
}

/**
 * Assign the VATUSA written course, and date the card.
 *
 * Their transcript is read first. Someone who has already passed the exam is
 * not enrolled a second time: the card is dated as completed with the day they
 * passed, and `alreadyPassed` says so.
 *
 * For S2, S3 and C1 the course is assigned on VATUSA itself, through its API,
 * in the name of our TA (or ATM). VATUSA has no course to assign for the basic
 * exam, and without an API key nothing can be assigned at all; in both cases
 * only the card is dated, and whoever pressed the button is told to assign it
 * on VATUSA themselves.
 *
 * VATUSA first, the card second: a card dated for a course VATUSA refused would
 * tell everyone it had been assigned when it had not.
 */
export async function assignVatusaCourse(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	by: string,
	now = new Date()
): Promise<FlowResult & { byHand?: string; alreadyPassed?: Date }> {
	const exam = academyExamFor(enrollment.course);
	if (!exam) return { ok: false, message: 'This course has no VATUSA written course.' };
	if (enrollment.vatusaAssignedOn) {
		return { ok: false, message: 'The VATUSA course is already marked as assigned.' };
	}

	const passed = await earlierPass(env, enrollment);
	if (passed) {
		const result = await completeVatusaCourse(db, env, enrollment, null, passed);
		return result.ok ? { ok: true, alreadyPassed: passed } : result;
	}

	let byHand: string | undefined;
	const key = vatusaKey(env);

	if (!key) {
		byHand = 'No VATUSA API key is set, so assign the course on VATUSA yourself.';
	} else {
		try {
			const courseId = (await fetchAcademyCourseIds())[exam];
			if (!courseId) {
				byHand = `VATUSA has no course to assign for the ${exam} exam through its API, so assign it on VATUSA yourself.`;
			} else {
				const assigner = await findAcademyAssigner(db);
				if (!assigner) {
					return {
						ok: false,
						message:
							'The roster shows no TA or ATM for the facility, so there is nobody to assign it as.'
					};
				}
				await enrollInAcademyCourse(key, courseId, enrollment.cid, assigner);
			}
		} catch (err) {
			const detail = err instanceof VatusaError ? err.message : String(err);
			console.error('[training-tools] VATUSA course assignment failed', enrollment.cid, detail);
			return { ok: false, message: `VATUSA would not assign the course: ${detail}` };
		}
	}

	const result = await onCard(
		db,
		env,
		enrollment,
		'assign VATUSA course',
		async (config, issueKey) => {
			await updateIssueFields(config, issueKey, {
				[JIRA_FIELDS.vatusaAssigned]: toFacilityDate(now)
			});
			await note(
				config,
				issueKey,
				byHand
					? `VATUSA ${exam} course marked as assigned by ${by}.`
					: `VATUSA ${exam} course assigned by ${by}.`
			);
		}
	);

	return result.ok ? { ok: true, byHand } : result;
}

/**
 * Date the card as having passed the VATUSA written course. Usually the cron
 * does this from VATUSA's transcript; this is for when it cannot, or for the
 * basic exam before a key exists.
 */
export async function completeVatusaCourse(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	by: string | null,
	on = new Date(),
	reads: IdentityReads = identityReads(env)
): Promise<FlowResult> {
	const exam = academyExamFor(enrollment.course);
	if (!exam) return { ok: false, message: 'This course has no VATUSA written course.' };
	if (enrollment.vatusaCompletedOn) {
		return { ok: false, message: 'The VATUSA course is already marked as completed.' };
	}

	const write: CardWrite = async (config, issueKey) => {
		await updateIssueFields(config, issueKey, {
			[JIRA_FIELDS.vatusaCompleted]: toFacilityDate(on)
		});
		await note(
			config,
			issueKey,
			by
				? `VATUSA ${exam} course marked as completed by ${by}.`
				: `VATUSA ${exam} exam passed, read from the VATUSA transcript.`
		);
	};
	return onCard(db, env, enrollment, 'complete VATUSA course', write, reads);
}

const NOT_TAKING_STUDENTS = 'That teacher is not taking students right now.';

/** Why a teacher can't be given this student (`teachRefusal`), as staff are told. */
const TEACH_REFUSED: Record<TeachRefusal, string> = {
	unavailable: NOT_TAKING_STUDENTS,
	self: 'Nobody is their own teacher.',
	'not-qualified': 'That teacher is not qualified to teach this course.'
};

/**
 * Give someone on the waitlist a teacher: the card gets `Teacher` and moves to
 * In Training, which is what dates `Teacher Assigned`.
 *
 * Refused until the VATUSA written course is passed, for a course that has
 * one, and for a teacher who may not teach the student (`teachRefusal`: on
 * LOA, off the roster, the student, or not qualified for the course).
 * `Teacher` is set before the move, which is the order TRK's own rule on that
 * transition needs.
 *
 * Throws `InitialsUnavailable`, before anything is written, while identity
 * can't be asked for initials: the card must never be given a CID in place of
 * a pair the teacher holds. The action checks first and refuses with a 503.
 */
export async function assignTeacher(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	teacherCid: string,
	by: string,
	reads: IdentityReads = identityReads(env)
): Promise<FlowResult> {
	if (enrollment.status !== 'waitlist') {
		return { ok: false, message: 'That request is no longer on the waitlist.' };
	}

	const gate = teacherGate(enrollment);
	if (!gate.open) {
		return {
			ok: false,
			message:
				gate.reason === 'not-assigned'
					? 'Assign the VATUSA written course first; a teacher comes after it is passed.'
					: 'They have not passed the VATUSA written course yet.'
		};
	}

	const [teachers, levels, people] = await Promise.all([
		requireTeachers(db, reads),
		getAllCurrentQualifications(db),
		getPeople(db)
	]);
	const teacher = teachers.find((candidate) => candidate.cid === teacherCid);

	if (!teacher) return { ok: false, message: NOT_TAKING_STUDENTS };
	const refused = teachRefusal(enrollment, teacher, levels.get(teacher.cid));
	if (refused) return { ok: false, message: TEACH_REFUSED[refused] };

	const label = teacherLabel(teacher, people.get(teacher.cid));

	const write: CardWrite = async (config, issueKey) => {
		// By option id, because the board's spelling is not ours.
		const option = await findSelectOption(config, issueKey, TEACHER_FIELD, [
			teacher.initials,
			teacher.cid
		]);
		if (!option) {
			return {
				ok: false,
				message: `TRK's Teacher list has no option for ${teacher.initials ?? teacher.cid}. Add it on the board, then try again.`
			};
		}

		// `Teacher Assigned` is not dated here: the move into In Training is, when
		// the card is read back (`dateCardMove`), the same as one made on the board.
		await updateIssueFields(config, issueKey, { [TEACHER_FIELD]: { id: option.id } });
		await holdTeacherCid(db, enrollment.id, teacher.cid);
		await transitionIssueToStatus(config, issueKey, IN_TRAINING_STATUS);
		await note(config, issueKey, `${label} assigned as teacher by ${by}.`);
	};
	return onCard(db, env, enrollment, 'assign teacher', write, reads);
}

/**
 * Give a student who already has a teacher a different one. Only `Teacher` on
 * the card changes: the card stays where it is, and `Teacher Assigned` keeps
 * the day their training began.
 *
 * The same rules as a first assignment: the new teacher must be active and
 * qualified for the course, and nobody is their own teacher. Throws while
 * identity can't be asked for initials, as `assignTeacher()` does.
 */
export async function changeTeacher(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	teacherCid: string,
	by: string,
	reads: IdentityReads = identityReads(env)
): Promise<FlowResult> {
	if (enrollment.status === 'waitlist') {
		return { ok: false, message: 'They have no teacher yet. Assign one instead.' };
	}

	const [teachers, levels, people] = await Promise.all([
		requireTeachers(db, reads),
		getAllCurrentQualifications(db),
		getPeople(db)
	]);
	const teacher = teachers.find((candidate) => candidate.cid === teacherCid);

	if (!teacher) return { ok: false, message: NOT_TAKING_STUDENTS };
	const refused = teachRefusal(enrollment, teacher, levels.get(teacher.cid));
	if (refused) return { ok: false, message: TEACH_REFUSED[refused] };
	if (isTheirs(enrollment, 'teacher', teacher)) {
		return { ok: false, message: 'That is already their teacher.' };
	}

	const label = teacherLabel(teacher, people.get(teacher.cid));
	const was = enrollment.teacher ?? 'nobody';

	const write: CardWrite = async (config, issueKey) => {
		const option = await findSelectOption(config, issueKey, TEACHER_FIELD, [
			teacher.initials,
			teacher.cid
		]);
		if (!option) {
			return {
				ok: false,
				message: `TRK's Teacher list has no option for ${teacher.initials ?? teacher.cid}. Add it on the board, then try again.`
			};
		}

		await updateIssueFields(config, issueKey, { [TEACHER_FIELD]: { id: option.id } });
		await holdTeacherCid(db, enrollment.id, teacher.cid);
		await note(config, issueKey, `Teacher changed from ${was} to ${label} by ${by}.`);
	};
	return onCard(db, env, enrollment, 'change teacher', write, reads);
}

/**
 * Move a request on the waitlist to another course. The date joined, and so
 * the place in line, stay. The card is written first, the course and the
 * cleared written-course dates together (they stay when both courses need the
 * same exam, `keepsWrittenCourse()`), then noted; our row follows once Jira
 * has accepted, since a card read doesn't apply the course. Jira refusing
 * changes nothing. A request not filed yet has no card: the row alone.
 *
 * The kept edition and what it earned go with the old course (its passes, a
 * placing and the plans it credited), and so do the CIDs held behind the
 * teacher and the examiner, and a lesson draft left from training. Back on the waitlist from Needs CATP (`gradesheetsEndedOn` set),
 * the day a teacher was assigned and the day gradesheets ended go too, and the
 * card's Teacher Assigned field with them (in the same card write), so the
 * new course gets gradesheets. The student isn't messaged, and
 * requirements aren't checked.
 *
 * Refused (409) while the student has another open request for the course
 * (`isOpenToStudent()`, the one place that decides it).
 */
export async function changeCourse(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	to: string,
	by: string,
	now: Date
): Promise<FlowResult> {
	const target = findCourse(to);
	if (!target || to === enrollment.course)
		return { ok: false, message: CHOOSE_COURSE, status: 400 };

	const theirs = await db
		.select()
		.from(enrollmentsTable)
		.where(eq(enrollmentsTable.cid, enrollment.cid));
	if (
		theirs.some(
			(other) => other.id !== enrollment.id && other.course === to && isOpenToStudent(other)
		)
	) {
		return {
			ok: false,
			message: `They already have an open request for ${target.name}.`,
			status: 409
		};
	}

	const clears = !keepsWrittenCourse(enrollment.course, to);
	const fromNeedsCatp = enrollment.gradesheetsEndedOn !== null;
	if (enrollment.jiraIssueKey) {
		const written = await onCard(db, env, enrollment, 'change course', async (config, issueKey) => {
			await updateIssueFields(config, issueKey, {
				[JIRA_FIELDS.course]: { id: target.jiraOptionId },
				...(clears
					? { [JIRA_FIELDS.vatusaAssigned]: null, [JIRA_FIELDS.vatusaCompleted]: null }
					: {}),
				// Or the next card read gives the day back.
				...(fromNeedsCatp ? { [JIRA_FIELDS.teacherAssigned]: null } : {})
			});
			await note(config, issueKey, `Course changed from ${enrollment.course} to ${to} by ${by}.`);
		});
		if (!written.ok) return written;
	}

	await db
		.update(enrollmentsTable)
		.set({
			course: target.code as Enrollment['course'],
			...(clears ? { vatusaAssignedOn: null, vatusaCompletedOn: null, vatusaReminder: null } : {}),
			...(fromNeedsCatp ? { teacherAssignedOn: null, gradesheetsEndedOn: null } : {}),
			editionId: null,
			editionNumber: null,
			editionOwedAt: null,
			lessonPasses: null,
			nextLessonPlanId: null,
			placedPlanId: null,
			placedReason: null,
			placedBy: null,
			placedAt: null,
			creditedPlanIds: null,
			// Whoever taught or examined the old course holds nothing on the new one.
			teacherCid: null,
			reInstructorCid: null,
			// A placing read before the change is stale.
			revision: sql`${enrollmentsTable.revision} + 1`,
			updatedAt: now
		})
		.where(eq(enrollmentsTable.id, enrollment.id));
	await db.delete(lessonDraftsTable).where(eq(lessonDraftsTable.enrollmentId, enrollment.id));
	await logOnRequest(db, { cid: enrollment.cid, course: target.code }, 'request.course', {
		from: enrollment.course,
		to: target.code,
		at: now
	});
	return { ok: true };
}

export const CHOOSE_COURSE = 'Choose another course.';

/**
 * Staff take someone off the list: the card moves to Removed. For a request
 * staff are ending — no response, no longer eligible — as opposed to one the
 * student is giving up, which is `withdrawStudent()`.
 *
 * The reason is written first, so the card never sits at Removed without it,
 * then the move, then a comment naming it.
 */
export async function removeStudent(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	reason: AdminRemovalReason,
	by: string
): Promise<FlowResult> {
	const { id, label } = REMOVAL_REASONS[reason];
	return onCard(db, env, enrollment, 'remove student', async (config, issueKey) => {
		await updateIssueFields(config, issueKey, { [JIRA_FIELDS.removalReason]: { id } });
		await transitionIssueToStatus(config, issueKey, REMOVED_STATUS);
		await note(config, issueKey, `Removed by ${by}: ${label}.`);
	});
}

/**
 * Staff record that the student has withdrawn: the card moves to Withdrawn,
 * the same place it goes when the student withdraws themselves, with a comment
 * saying who recorded it. Kept apart from Removed so a report can still tell
 * "they left" from "we removed them".
 */
export async function withdrawStudent(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	by: string
): Promise<FlowResult> {
	return onCard(db, env, enrollment, 'withdraw student', async (config, issueKey) => {
		await transitionIssueToStatus(config, issueKey, WITHDRAWN_STATUS);
		await note(config, issueKey, `Withdrawn at the student's request, recorded by ${by}.`);
	});
}

export type AcademyPassResult = {
	/** Requests with a VATUSA course assigned and not yet passed. */
	pending: number;
	/** Of those, how many VATUSA's transcript shows as passed, now dated. */
	completed: number;
	skipped?: 'no-api-key' | 'jira-not-configured';
};

/** How many transcripts one run reads: one call to VATUSA each. */
const TRANSCRIPT_BATCH = 20;

/**
 * Date the card for anyone who has passed the VATUSA written course since it
 * was assigned, by reading their transcript. Run by the cron, so staff do not
 * have to watch VATUSA and press a button.
 *
 * Only requests whose course was assigned are checked: that is the list of
 * people someone is waiting on. One failing is logged and the rest still run.
 */
export async function completePassedVatusaCourses(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads = identityReads(env)
): Promise<AcademyPassResult> {
	const key = vatusaKey(env);
	if (!key) return { pending: 0, completed: 0, skipped: 'no-api-key' };
	if (!resolveJiraConfig(env)) return { pending: 0, completed: 0, skipped: 'jira-not-configured' };

	const open = (
		await db
			.select()
			.from(enrollmentsTable)
			.where(
				and(
					isNotNull(enrollmentsTable.vatusaAssignedOn),
					isNull(enrollmentsTable.vatusaCompletedOn),
					isNotNull(enrollmentsTable.jiraIssueKey),
					isNull(enrollmentsTable.withdrawnAt)
				)
			)
			// Longest unchecked first, so a backlog larger than a batch still drains.
			.orderBy(asc(enrollmentsTable.jiraStatusSyncedAt))
	).filter(
		(enrollment) =>
			!(CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(enrollment.status) &&
			academyExamFor(enrollment.course) !== null
	);

	let completed = 0;

	for (const enrollment of open.slice(0, TRANSCRIPT_BATCH)) {
		try {
			const exam = academyExamFor(enrollment.course)!;
			const transcript = await fetchAcademyTranscript(key, enrollment.cid);
			const passed = firstPass(transcript[exam]);

			if (!passed) {
				// Touch the row so the next run checks someone else first.
				await syncEnrollmentIssue(db, env, enrollment.jiraIssueKey!);
				continue;
			}

			const result = await completeVatusaCourse(db, env, enrollment, null, passed, reads);
			if (result.ok) completed += 1;
		} catch (err) {
			console.error(
				'[training-tools] VATUSA transcript check failed',
				enrollment.cid,
				err instanceof VatusaError ? err.message : err
			);
		}
	}

	return { pending: open.length, completed };
}
