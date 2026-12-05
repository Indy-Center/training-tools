/**
 * The teacher roster's rules: who is a teacher, what they may be qualified for
 * per course, and how their student slots count.
 *
 * Not under `$lib/server/` on purpose — the teacher pages render these, and a
 * form that offers only the levels a teacher may hold has to know the rules
 * client-side too. The server re-checks every one of them on submit.
 *
 * Everything here is pure, in the same shape as `$lib/certifications.ts`, so
 * the policy is testable without a database. See
 * decisions/0017-teacher-roster-and-qualifications.md and DEV-175.
 */
import { CREDENTIALS, findCredential, type CredentialCode } from './certifications';
import { FACILITY_ID, RATING_S3 } from './config';
import { findCourse } from './courses';
import { AVAILABILITY_MAX_LENGTH } from './enrollment';

/**
 * The VATUSA facility roles that put someone on the teacher roster: `INS`
 * (instructor) and `MTR` (mentor), held at **our** facility.
 *
 * Verified against the live roster on 2026-09-30: 3 `ZID:INS` and 7 `ZID:MTR`.
 * Visiting controllers often hold INS or MTR at their home facility, which is
 * why the facility is checked, not just the role.
 */
export const TEACHER_ROLES = ['INS', 'MTR'] as const;
export type TeacherRole = (typeof TEACHER_ROLES)[number];

/** A teacher on LOA keeps their profile and slots, but takes no new students. */
export const TEACHER_STATUSES = ['active', 'loa'] as const;
export type TeacherStatus = (typeof TEACHER_STATUSES)[number];

export const TEACHER_STATUS_LABELS: Record<TeacherStatus, string> = {
	active: 'Active',
	loa: 'LOA'
};

/**
 * What a teacher may do on one course. No row at all is "No Qual".
 *
 * Ordered lowest to highest; `evaluator` is "Teacher and Evaluator" — it
 * includes teaching.
 */
export const QUALIFICATION_LEVELS = ['training', 'teacher', 'evaluator'] as const;
export type QualificationLevel = (typeof QUALIFICATION_LEVELS)[number];

export const QUALIFICATION_LEVEL_LABELS: Record<QualificationLevel | 'none', string> = {
	none: 'No Qual',
	training: 'Training',
	teacher: 'Teacher',
	evaluator: 'Teacher and Evaluator'
};

/** Short form, for the roster grid. */
export const QUALIFICATION_LEVEL_SHORT: Record<QualificationLevel, string> = {
	training: 'Trn',
	teacher: 'T',
	evaluator: 'T+E'
};

/**
 * Every credential in the catalogue carries a qualification — courses and
 * endorsements alike. Event endorsements are not in the catalogue yet, and
 * gain a column automatically when they are added to it.
 */
export const QUALIFICATION_CREDENTIALS = CREDENTIALS;

/** The two kinds of credential, as a list of qualifications heads them. */
export const CREDENTIAL_KIND_HEADINGS = [
	{ kind: 'certification', title: 'Certifications' },
	{ kind: 'endorsement', title: 'Endorsements' }
] as const;

/**
 * Courses that end in an evaluation, and the VATSIM rating it examines for.
 *
 * Only these four can have an evaluator. A-GC is a certification but has no
 * rating exam; endorsements (S-LC, T2-CTR, events) never do.
 */
export const RATING_EXAMS: Readonly<Partial<Record<CredentialCode, string>>> = {
	'S-GC': 'S1',
	'A-LC': 'S2',
	'T-RC': 'S3',
	'E-RC': 'C1'
};

/**
 * How long a teacher may be off the teacher roster before their
 * qualifications end. Someone who returns sooner still holds them.
 */
export const QUALIFICATION_RETENTION_MONTHS = 6;

/**
 * Enrollment statuses that put a student on a teacher's list. `needs-catp` is
 * here because the student is still theirs: the exam was not passed, and the
 * TA decides what further training they get.
 */
export const ASSIGNED_STATUSES = ['in-training', 'rating-exam', 'needs-catp'] as const;

/**
 * Enrollment statuses that use up a slot. A student at their rating exam is
 * still assigned, but is being examined rather than taught.
 */
export const SLOT_STATUSES = ['in-training'] as const;

export type TeacherFacts = {
	roles: readonly string[];
	/** VATSIM rating id from the roster mirror. */
	rating: number;
};

/** The roles in one VATUSA roster entry that make someone a teacher here. */
export function teacherRolesFrom(
	roles: readonly { facility?: string; role?: string }[] | null | undefined
): TeacherRole[] {
	const held = new Set<TeacherRole>();
	for (const entry of roles ?? []) {
		if (entry.facility !== FACILITY_ID) continue;
		const role = TEACHER_ROLES.find((candidate) => candidate === entry.role);
		if (role) held.add(role);
	}
	// Fixed order, so a stored list compares equal however VATUSA ordered it.
	return TEACHER_ROLES.filter((role) => held.has(role));
}

export function isInstructor(teacher: Pick<TeacherFacts, 'roles'>): boolean {
	return teacher.roles.includes('INS');
}

export function hasEvaluation(code: string): boolean {
	return RATING_EXAMS[code as CredentialCode] !== undefined;
}

/**
 * The level an instructor holds on a course without anyone granting it, or
 * null for anyone who is not an instructor. `ZID:INS` is how we know someone is
 * an I1 for us.
 *
 * Instructors teach everything: they evaluate every course that has an
 * evaluation, and are Teacher on every other course and endorsement.
 */
export function automaticLevel(
	code: string,
	teacher: Pick<TeacherFacts, 'roles'>
): QualificationLevel | null {
	if (!isInstructor(teacher) || !findCredential(code)) return null;
	return hasEvaluation(code) ? 'evaluator' : 'teacher';
}

/**
 * Whether a teacher may be an evaluator on a course at all.
 *
 * - Instructors: on every course with an evaluation (automatically —
 *   `automaticLevel`).
 * - Mentors rated S3 or higher: on S-GC only, and only when granted by hand.
 * - Nobody else — not an S2 mentor, and not a mentor on E-RC.
 */
export function canEvaluate(code: string, teacher: TeacherFacts): boolean {
	if (!hasEvaluation(code)) return false;
	if (isInstructor(teacher)) return true;
	return code === 'S-GC' && teacher.roles.includes('MTR') && teacher.rating >= RATING_S3;
}

/** The levels a teacher may be given on a course, lowest first. */
export function allowedLevels(code: string, teacher: TeacherFacts): QualificationLevel[] {
	return QUALIFICATION_LEVELS.filter(
		(level) => level !== 'evaluator' || canEvaluate(code, teacher)
	);
}

/**
 * Why a level cannot be set, or null when it can. `null` for the level means
 * No Qual.
 */
export function levelProblem(
	code: string,
	level: QualificationLevel | null,
	teacher: TeacherFacts
): string | null {
	if (!findCredential(code)) return `${code} is not a course or endorsement`;

	// The sync would put it straight back, so the form must not pretend.
	const automatic = automaticLevel(code, teacher);
	if (automatic && level !== automatic) {
		return automatic === 'evaluator'
			? `Instructors evaluate ${code} automatically`
			: `Instructors teach ${code} automatically`;
	}

	if (level === 'evaluator' && !canEvaluate(code, teacher)) {
		return hasEvaluation(code)
			? `Only instructors, or S3+ mentors on S-GC, can evaluate ${code}`
			: `${code} has no evaluation`;
	}

	return null;
}

/**
 * The level the rules would move a held one to, or null when it stands.
 *
 * Only ever lowers `evaluator` to `teacher` — for someone who lost INS, or a
 * mentor whose rating dropped below S3. Raising an instructor is
 * `automaticLevel`'s job, not this one's.
 */
export function downgradeFor(
	code: string,
	level: QualificationLevel,
	teacher: TeacherFacts
): QualificationLevel | null {
	return level === 'evaluator' && !canEvaluate(code, teacher) ? 'teacher' : null;
}

/** True once a teacher has been off the roster long enough to lose their qualifications. */
export function qualificationsExpired(removedAt: Date | null, now: Date): boolean {
	if (!removedAt) return false;
	const cutoff = new Date(now);
	cutoff.setUTCMonth(cutoff.getUTCMonth() - QUALIFICATION_RETENTION_MONTHS);
	return removedAt.getTime() < cutoff.getTime();
}

export type SlotSummary = {
	/** What the teacher set, or null when they have not said. */
	total: number | null;
	/** Students in training with them. */
	used: number;
	/**
	 * Open slots that count as available anywhere in the app. Always 0 on LOA:
	 * the slots stay visible so a teacher can show they are ready to come back,
	 * but they are not open. Null when no total has been set.
	 */
	available: number | null;
};

export function slotSummary(input: {
	status: TeacherStatus;
	studentSlots: number | null;
	inTraining: number;
}): SlotSummary {
	const total = input.studentSlots;
	if (total === null) return { total, used: input.inTraining, available: null };

	return {
		total,
		used: input.inTraining,
		available: input.status === 'loa' ? 0 : Math.max(total - input.inTraining, 0)
	};
}

/**
 * How full a teacher is, for colouring their count wherever students are
 * paired: `room` for slots to spare (none used is the most room), `full` for
 * exactly their slots, `over` for more students than slots. `closed` is LOA,
 * whose slots are not open; `unset` is no slots set to compare with.
 */
export type SlotsTone = 'room' | 'full' | 'over' | 'closed' | 'unset';

/** How full a teacher is. LOA comes first: their slots are not open, whatever the count. */
export function slotsTone(
	slots: Pick<SlotSummary, 'total' | 'used'>,
	status: TeacherStatus
): SlotsTone {
	if (status === 'loa') return 'closed';
	if (slots.total === null) return 'unset';
	if (slots.used === slots.total) return 'full';
	return slots.used > slots.total ? 'over' : 'room';
}

/**
 * Operating initials as stored: two letters, upper case. Returns null for
 * anything else rather than guessing at what was meant.
 */
export function normalizeInitials(input: string | null | undefined): string | null {
	const value = (input ?? '').trim().toUpperCase();
	return /^[A-Z]{2}$/.test(value) ? value : null;
}

/** Where a controller sets their operating initials: their Indy Center profile. */
export const INITIALS_PROFILE_URL = 'https://flyindycenter.com/profile?edit#controlling';

/** A teacher as the shared-pair rule sees them. */
export type PairHolder = {
	cid: string;
	/** Their pair in identity, or null when they have none there. */
	initials: string | null;
	joinedAt: Date;
	removedAt: Date | null;
	/** The roster's `facility_joined_at`, or null when the roster has none. */
	facilityJoinedAt: string | null;
};

/** A pair another teacher keeps, and who keeps it. */
export type SharedInitials = { initials: string; withCid: string };

/**
 * Identity lets two members hold the same pair, and a pair has to mean one
 * teacher here. Among the teachers on the roster who hold a pair, the oldest
 * keeps it: the earliest `joinedAt`, then the earlier `facilityJoinedAt` (none
 * counts as latest), then the lower CID. Every other holder is returned, by
 * CID, with the pair and who keeps it; they count as having no initials.
 *
 * A removed teacher is never compared: they keep their own pair, for leaver
 * labels, and never hold an active teacher.
 */
export function sharedInitials(teachers: readonly PairHolder[]): Map<string, SharedInitials> {
	const holders = new Map<string, PairHolder[]>();
	for (const teacher of teachers) {
		if (teacher.removedAt !== null || !teacher.initials) continue;
		const sharing = holders.get(teacher.initials);
		if (sharing) sharing.push(teacher);
		else holders.set(teacher.initials, [teacher]);
	}

	const held = new Map<string, SharedInitials>();
	for (const [initials, sharing] of holders) {
		const [oldest, ...newer] = [...sharing].sort(olderFirst);
		for (const teacher of newer) held.set(teacher.cid, { initials, withCid: oldest.cid });
	}
	return held;
}

/** A sentence that ends in a link to where initials are set. */
export type InitialsNotice = { lead: string; linkText: string; href: string };

/** The line the teacher page shows where staff once set initials. */
export const INITIALS_SET_ON_PROFILE: InitialsNotice = {
	lead: 'Teachers set their initials on their ',
	linkText: 'Indy Center profile',
	href: INITIALS_PROFILE_URL
};

/**
 * Why a teacher on the roster counts as having no initials, and where they fix
 * it: they have none in identity, or an older teacher keeps their pair. Null
 * for a teacher with a pair of their own, and for one who has left.
 */
export function initialsNotice(
	teacher: {
		initials: string | null;
		sharedInitials: SharedInitials | null;
		removedAt: Date | null;
	},
	nameOf: (cid: string) => string
): InitialsNotice | null {
	if (teacher.removedAt !== null) return null;
	const { linkText, href } = INITIALS_SET_ON_PROFILE;

	const shared = teacher.sharedInitials;
	if (shared) {
		return {
			lead: `Shares initials ${shared.initials} with ${nameOf(shared.withCid)}. Choose another pair on your `,
			linkText,
			href
		};
	}
	if (!teacher.initials) {
		return { lead: 'Has no initials yet. Choose a pair on your ', linkText, href };
	}
	return null;
}

function olderFirst(a: PairHolder, b: PairHolder): number {
	return (
		a.joinedAt.getTime() - b.joinedAt.getTime() ||
		facilityJoined(a) - facilityJoined(b) ||
		// CIDs are numbers; anything else falls back to the text.
		Number(a.cid) - Number(b.cid) ||
		a.cid.localeCompare(b.cid)
	);
}

/** When the roster says they joined the facility; none, or unreadable, counts as latest. */
function facilityJoined(teacher: PairHolder): number {
	const at = teacher.facilityJoinedAt ? Date.parse(teacher.facilityJoinedAt) : NaN;
	return Number.isNaN(at) ? Number.MAX_SAFE_INTEGER : at;
}

/**
 * What stands for a teacher in TRK's `Teacher` and `RE Instructor` dropdowns:
 * their initials, or their CID until they have some.
 */
export function jiraOptionValue(teacher: { cid: string; initials: string | null }): string {
	return teacher.initials ?? teacher.cid;
}

/** A request's `Teacher` as the card names them, and the CID the app holds behind the name. */
export type TeacherName = { teacher: string | null; teacherCid: string | null };

/** A request's `RE Instructor` as the card names them, and the CID the app holds behind the name. */
export type ExaminerName = { reInstructor: string | null; reInstructorCid: string | null };

/**
 * Whether a request is this person's, as its teacher or as its examiner: the
 * one place that says whose a card is. Every check of it asks here.
 *
 * Where the request holds a CID behind the name (the app wrote the name, or
 * the read-back resolved it), that CID alone decides: initials can be changed
 * in identity, and two teachers can hold one pair, so the name on the card
 * says nothing then, not even when it no longer matches the holder's pair.
 * Where none is held (a value typed on the board by hand, a request from
 * before the CIDs were kept), the card's value decides, by initials or CID
 * (`isAssignedTo()`). A card that names nobody is nobody's.
 */
export function isTheirs(
	request: TeacherName,
	as: 'teacher',
	person: { cid: string; initials: string | null }
): boolean;
export function isTheirs(
	request: ExaminerName,
	as: 'examiner',
	person: { cid: string; initials: string | null }
): boolean;
export function isTheirs(
	request: Partial<TeacherName & ExaminerName>,
	as: 'teacher' | 'examiner',
	person: { cid: string; initials: string | null }
): boolean {
	const value = (as === 'teacher' ? request.teacher : request.reInstructor) ?? null;
	const held = (as === 'teacher' ? request.teacherCid : request.reInstructorCid) ?? null;
	if (!value?.trim()) return false;
	if (held) return held === person.cid;
	return isAssignedTo(value, person);
}

/**
 * The CID to judge a card read live by. What a request holds is behind the
 * name our row has: it stands while the card still shows that value, and a
 * card that shows another now is judged by its value alone (null).
 */
export function heldBehind(
	live: string | null | undefined,
	row: string | null,
	held: string | null
): string | null {
	const shown = live?.trim().toUpperCase();
	return shown && shown === row?.trim().toUpperCase() ? held : null;
}

/**
 * The teacher a request names, as its teacher or its examiner: the one
 * `isTheirs()` says it is. By the held CID where there is one (nobody when
 * that teacher isn't among `teachers`), else as `findTeacher()` reads the
 * card's value.
 */
export function teacherNamed<
	T extends { cid: string; initials: string | null; removedAt: Date | null }
>(request: TeacherName, as: 'teacher', teachers: readonly T[]): T | null;
export function teacherNamed<
	T extends { cid: string; initials: string | null; removedAt: Date | null }
>(request: ExaminerName, as: 'examiner', teachers: readonly T[]): T | null;
export function teacherNamed<
	T extends { cid: string; initials: string | null; removedAt: Date | null }
>(
	request: Partial<TeacherName & ExaminerName>,
	as: 'teacher' | 'examiner',
	teachers: readonly T[]
): T | null {
	const value = (as === 'teacher' ? request.teacher : request.reInstructor) ?? null;
	const held = (as === 'teacher' ? request.teacherCid : request.reInstructorCid) ?? null;
	if (!value?.trim()) return null;
	if (held) return teachers.find((teacher) => teacher.cid === held) ?? null;
	return findTeacher(value, teachers);
}

/**
 * Whether a TRK `Teacher` or `RE Instructor` value means this teacher, by the
 * value alone. Matches initials or CID, so students assigned while a teacher
 * had no initials still show up after they get some. Case-insensitive, because
 * the board is edited by hand.
 *
 * Whose a request is is `isTheirs()`, which asks this only where the request
 * holds no CID. Called directly only for a value that belongs to no request's
 * held CID: the board's dropdown options, a card read live.
 */
export function isAssignedTo(
	enrollmentTeacher: string | null,
	teacher: { cid: string; initials: string | null }
): boolean {
	if (!enrollmentTeacher) return false;
	const value = enrollmentTeacher.trim().toUpperCase();
	return value === teacher.cid || (teacher.initials !== null && value === teacher.initials);
}

/**
 * The teacher a board value (`Teacher`, `RE Instructor`) means, matched as
 * `isAssignedTo` matches. A teacher on the roster comes first: a former one
 * keeps their pair, and a current teacher can hold the same one. Among former
 * teachers, whoever left last. Null for a value that is nobody's.
 */
export function findTeacher<
	T extends { cid: string; initials: string | null; removedAt: Date | null }
>(value: string | null, teachers: readonly T[]): T | null {
	const matches = teachers.filter((teacher) => isAssignedTo(value, teacher));
	return (
		matches.find((teacher) => teacher.removedAt === null) ??
		matches.sort((a, b) => b.removedAt!.getTime() - a.removedAt!.getTime())[0] ??
		null
	);
}

/**
 * Whether a teacher's qualifications let them take a student on a course:
 * Teacher, or Teacher and Evaluator. Custom Training has no qualification of
 * its own, so any teacher may be given it.
 */
export function mayTeach(course: string, levels: ReadonlyMap<string, string> | undefined): boolean {
	if (findCourse(course)?.examOptional) return true;
	const level = levels?.get(course);
	return level === 'teacher' || level === 'evaluator';
}

/** Why a teacher may not teach a student: off the roster or on LOA, the student themselves, or unqualified. */
export type TeachRefusal = 'unavailable' | 'self' | 'not-qualified';

/**
 * Who may teach a student on a course, the one rule: a teacher on the roster
 * and active (not on LOA), who is not the student, and who may teach the
 * course (`mayTeach`). Null when they may. Giving a student a teacher asks it,
 * and so does every teacher reaching a student (`mayOpenRequest`).
 */
export function teachRefusal(
	student: { cid: string; course: string },
	teacher: { cid: string; status: string; removedAt: Date | null },
	levels: ReadonlyMap<string, string> | undefined
): TeachRefusal | null {
	if (teacher.removedAt !== null || teacher.status !== 'active') return 'unavailable';
	if (student.cid === teacher.cid) return 'self';
	if (!mayTeach(student.course, levels)) return 'not-qualified';
	return null;
}

/**
 * Whether this teacher may open a student's request: they may teach its
 * student (`teachRefusal`), and it is at In Training, Rating Exam or Needs
 * CATP and not withdrawn.
 *
 * The one rule for a teacher reaching a student, whoever the card names: any
 * teacher who may teach the course may cover.
 */
export function mayOpenRequest(
	request: { cid: string; course: string; status: string; withdrawnAt?: Date | null },
	teacher: { cid: string; status: string; removedAt: Date | null },
	levels: ReadonlyMap<string, QualificationLevel>
): boolean {
	if (request.withdrawnAt) return false;
	if (!(ASSIGNED_STATUSES as readonly string[]).includes(request.status)) return false;
	return teachRefusal(request, teacher, levels) === null;
}

/** Guards against a typo like 30 for 3; no real teacher is near it. */
export const MAX_STUDENT_SLOTS = 20;

/**
 * A teacher's message to their students. Short on purpose: it rides along in
 * the pairing message, which has Discord's 2,000 characters to fit in.
 */
export const STUDENT_MESSAGE_MAX_LENGTH = 500;

export type TeacherProfileInput = {
	availability?: unknown;
	studentSlots?: unknown;
	studentMessage?: unknown;
};

type TeacherProfileErrors = {
	availability?: string;
	studentSlots?: string;
	studentMessage?: string;
};

export type TeacherProfileValidation =
	| {
			ok: true;
			values: {
				availability: string | null;
				studentSlots: number | null;
				studentMessage: string | null;
			};
	  }
	| { ok: false; errors: TeacherProfileErrors };

/**
 * The teacher-editable part of a profile, from a form. All of it may be
 * cleared: blank means "not set", and for slots that is not the same as zero.
 */
export function validateTeacherProfile(input: TeacherProfileInput): TeacherProfileValidation {
	const errors: TeacherProfileErrors = {};

	const messageText = typeof input.studentMessage === 'string' ? input.studentMessage.trim() : '';
	if (messageText.length > STUDENT_MESSAGE_MAX_LENGTH) {
		errors.studentMessage = `Keep this under ${STUDENT_MESSAGE_MAX_LENGTH} characters.`;
	}

	const availabilityText = typeof input.availability === 'string' ? input.availability.trim() : '';
	if (availabilityText.length > AVAILABILITY_MAX_LENGTH) {
		errors.availability = `Keep this under ${AVAILABILITY_MAX_LENGTH} characters.`;
	}

	const slotsText = typeof input.studentSlots === 'string' ? input.studentSlots.trim() : '';
	const slots = slotsText === '' ? null : Number(slotsText);
	if (slots !== null && (!Number.isInteger(slots) || slots < 0 || slots > MAX_STUDENT_SLOTS)) {
		errors.studentSlots = `Enter a whole number from 0 to ${MAX_STUDENT_SLOTS}, or leave it blank.`;
	}

	if (Object.keys(errors).length > 0) return { ok: false, errors };
	return {
		ok: true,
		values: {
			availability: availabilityText || null,
			studentSlots: slots,
			studentMessage: messageText || null
		}
	};
}
