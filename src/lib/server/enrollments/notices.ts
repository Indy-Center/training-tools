import { enrollmentPagePath } from '$lib/card-page';
import { SITE_URL } from '$lib/config';
import { findCourse } from '$lib/courses';
import type { ExamResult } from '$lib/ctrs';
import { NOTIFICATION_LABELS, STATUS_LABELS } from '$lib/enrollment-status';
import { formatCardDate } from '$lib/format';
import type { DirectNotice, Notice } from '$lib/server/notify';
import { academyDeadline, ACADEMY_COURSE_DAYS, type AcademyReminder } from '$lib/vatusa-reminders';
import { MOST_PERCENT, shareText } from './training-share';

/**
 * What the end of a course tells people, and when. Pure, so who is told what is
 * tested without Discord.
 *
 * Students and teachers are not told anything here yet: TRK's own notification
 * script does that for now (DEV-176). These are for the people who act next —
 * evaluators, and the training admins.
 */

/** Which notice, if any, a request arriving at a status gets. */
export type Announcement = 'exam-ready' | 'needs-catp' | 'awaiting-audit';

export function announcementFor(status: string): Announcement | null {
	switch (status) {
		case 'rating-exam':
			return 'exam-ready';
		case 'needs-catp':
			return 'needs-catp';
		case 'certification-update':
			return 'awaiting-audit';
		default:
			return null;
	}
}

/** A request as a notice describes it. */
export type NoticeRequest = {
	name: string;
	cid: string;
	course: string;
	/** TRK's `Teacher` value. */
	teacher: string | null;
	/** TRK's `RE Instructor` value. */
	examiner: string | null;
	issueKey: string | null;
	/** The TRK card, when Jira's address is known. */
	issueUrl: string | null;
};

function course(code: string): string {
	const found = findCourse(code);
	return found ? `${found.name} (${found.code})` : code;
}

function student(request: Pick<NoticeRequest, 'name' | 'cid'>): string {
	return `${request.name} (${request.cid})`;
}

/**
 * A student's name for a message to a teacher: linked, in Discord's markdown,
 * to the request's page, or plain when the request has no card. Brackets in
 * the name are escaped so they can't end the link early.
 */
export function teacherLinkedName(name: string, cid: string, issueKey: string | null): string {
	if (!issueKey) return name;
	const text = name.replace(/[[\]\\]/g, (char) => `\\${char}`);
	return `[${text}](${SITE_URL}${enrollmentPagePath(cid, issueKey)})`;
}

/** The `Student` field of a message to teachers: the linked name, then the CID. */
export function teacherStudentField(name: string, cid: string, issueKey: string | null): string {
	return `${teacherLinkedName(name, cid, issueKey)} (${cid})`;
}

/**
 * The request's page (`/students/{cid}/enrollments/{key}`), where a training
 * admin edits its card, absolute, or null when it has no card. For a notice
 * whose next step is an admin's on the card; the card on Jira stays in the
 * `TRK card` field.
 */
function cardPage(request: Pick<NoticeRequest, 'cid' | 'issueKey'>): string | null {
	return request.issueKey
		? `${SITE_URL}${enrollmentPagePath(request.cid, request.issueKey)}`
		: null;
}

function card(request: NoticeRequest): NonNullable<Notice['fields']> {
	if (!request.issueKey) return [];
	return [
		{
			label: 'TRK card',
			value: request.issueUrl ? `[${request.issueKey}](${request.issueUrl})` : request.issueKey
		}
	];
}

/**
 * A student withdrew their own request. The card is commented on and moved, but
 * nobody is watching the board for that — and if they were in training, their
 * teacher has a slot back. `was` is the status they withdrew from.
 */
export function withdrawnNotice(request: NoticeRequest & { was: string }): Notice {
	const midCourse = request.was !== 'waitlist';

	return {
		audience: 'training-admins',
		tone: midCourse ? 'warning' : 'info',
		title: `Withdrawn: ${request.name}`,
		summary: `${request.name} withdrew from ${course(request.course)}.`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Was', value: STATUS_LABELS[request.was] ?? request.was },
			...(request.teacher ? [{ label: 'Teacher', value: request.teacher }] : []),
			...(request.examiner ? [{ label: 'Examiner', value: request.examiner }] : []),
			...card(request)
		]
	};
}

/** What the exam post says while nobody has claimed it. */
export const EXAM_WAITING = 'Waiting for an examiner';

/** How the exam post's status begins once someone has claimed it. */
export const CLAIMED_BY = 'Claimed by ';

/**
 * Where a rating exam stands, for its post in the instructors' channel: the
 * line it shows while the exam is open, or null once it is over — passed, not
 * passed, withdrawn or sent back — when the post is removed.
 *
 * `examiner` is whoever claimed it, as they should be named.
 */
export function examStatus(request: {
	status: string;
	withdrawn: boolean;
	examiner: string | null;
}): string | null {
	if (request.withdrawn || request.status !== 'rating-exam') return null;
	return request.examiner?.trim() ? `${CLAIMED_BY}${request.examiner.trim()}` : EXAM_WAITING;
}

/**
 * A student is at Rating Exam. Goes to the instructors' channel, pings the
 * evaluators who could take it, and is kept up to date with `status` until the
 * exam is over.
 */
export function examReadyNotice(
	request: NoticeRequest & { availability: string | null },
	evaluators: string[],
	status: string = EXAM_WAITING
): Notice {
	return {
		audience: 'instructors',
		title: `Rating exam recommended ${course(request.course)}`,
		summary: `${request.name} has finished training and needs a rating exam.`,
		link: `${SITE_URL}/teach`,
		mention: evaluators,
		buttons: [{ label: 'Open Teach', url: `${SITE_URL}/teach` }],
		fields: [
			{ label: 'Status', value: status },
			{ label: 'Student', value: teacherStudentField(request.name, request.cid, request.issueKey) },
			{ label: 'Taught by', value: request.teacher ?? 'not set' },
			...(request.availability ? [{ label: 'Availability', value: request.availability }] : [])
			// No TRK card: the people this goes to have no access to the board.
		]
	};
}

/**
 * A card is at Needs CATP: the student needs corrective training before going
 * on. Reached from a rating exam that was not passed, or from In Training when
 * a teacher asks for one, so it only says an exam was failed when told so.
 */
export function needsCatpNotice(
	request: NoticeRequest,
	// Only a card that came from Rating Exam failed one.
	afterExam = true
): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: afterExam ? `Rating exam failed: ${request.name}` : `Needs CATP: ${request.name}`,
		summary: afterExam
			? `${request.name} failed their rating exam.`
			: `${request.name} needs a corrective action training plan.`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Course', value: course(request.course) },
			{ label: 'Taught by', value: request.teacher ?? 'not set' },
			...(request.examiner ? [{ label: 'Examined by', value: request.examiner }] : []),
			...card(request)
		]
	};
}

/** Training finished and the certification is applied: over to the TA. */
export function awaitingAuditNotice(request: NoticeRequest & { holds: string | null }): Notice {
	return {
		audience: 'training-admins',
		title: `Ready for audit: ${request.name}`,
		summary: `${request.name} completed ${request.course}.`,
		link: `${SITE_URL}/admin/audit`,
		fields: [
			{ label: 'Taught by', value: request.teacher ?? 'not set' },
			...(request.examiner ? [{ label: 'Examined by', value: request.examiner }] : []),
			{ label: 'Now holds', value: request.holds ?? 'no certification' },
			...card(request)
		]
	};
}

/**
 * A card is at Certification Update without the fields that show the course was
 * finished, so nothing has been granted. Somebody has to look at the card.
 */
export function certificationHeldNotice(request: NoticeRequest, missing: string[]): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Certification not applied: ${request.name}`,
		summary:
			'The card is at Audit but is missing what shows the course was finished, so nothing has been granted. Fill it in on the card, or move the card back if it is there by mistake.',
		link: cardPage(request) ?? `${SITE_URL}/admin/audit`,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Course', value: course(request.course) },
			{ label: 'Missing on the card', value: missing.join(', ') },
			...card(request)
		]
	};
}

/**
 * A CTRS record filed on VATUSA that the read-back would not act on
 * (decisions/0038). `says` is what it records: an exam result, or a Recommend.
 */
export type CtrsRecordNotice = {
	id: number;
	/** The record's facility day, `YYYY-MM-DD`. */
	day: string;
	says: ExamResult | 'recommend';
	position: string;
};

const RECORD_SAYS: Record<CtrsRecordNotice['says'], string> = {
	passed: 'giving a pass',
	'not-passed': 'giving a fail',
	recommend: 'recommending a rating exam'
};

/** Every CTRS notice: what the record was, and that the card stayed put. */
function ctrsNotice(request: NoticeRequest, record: CtrsRecordNotice, summary: string): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `CTRS record not acted on: ${request.name}`,
		summary,
		link: cardPage(request) ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Course', value: course(request.course) },
			{ label: 'CTRS record', value: String(record.id) },
			...card(request)
		]
	};
}

/** "Jo Rivera (1234567)'s Terminal Radar Control (T-RC) has a CTRS record of October 25, 2026 giving a pass" */
function recordLine(request: NoticeRequest, record: CtrsRecordNotice): string {
	return `${student(request)}'s ${course(request.course)} has a CTRS record of ${formatCardDate(record.day, 'long')} ${RECORD_SAYS[record.says]}`;
}

const CHECK_BY_HAND = 'Check the record on VATUSA, and move the card by hand if it stands.';

/**
 * A pass or fail at Rating Exam filed by the student's own teacher on the card.
 * The card stays where it is: the examiner is never the teacher (0021).
 */
export function ctrsTeacherRecordNotice(
	request: NoticeRequest,
	/** `filedBy`: the teacher's name, or their CID when nobody here has it. */
	record: CtrsRecordNotice & { filedBy: string }
): Notice {
	return ctrsNotice(
		request,
		record,
		`${recordLine(request, record)}, filed by ${record.filedBy}, who is their teacher on the card. The card was not moved: the examiner can't be the student's teacher. ${CHECK_BY_HAND}`
	);
}

/**
 * A pass or fail at Rating Exam filed by someone who gave more than 40% of the
 * student's training (decisions/0049): the card stays where it is.
 */
export function ctrsOverShareNotice(
	request: NoticeRequest,
	/** `filedBy`: the examiner's name, or their CID when nobody here has it; `percent`, their share. */
	record: CtrsRecordNotice & { filedBy: string; percent: number }
): Notice {
	return ctrsNotice(
		request,
		record,
		`${recordLine(request, record)}, filed by ${record.filedBy}, who gave ${shareText(record.percent)} of their training. The card was not moved: a teacher who gave more than ${MOST_PERCENT}% of the training can't examine. ${CHECK_BY_HAND}`
	);
}

/**
 * A Recommend for a card In Training filed by someone who isn't the card's
 * teacher, or for a card that has none.
 */
export function ctrsRecommendNotice(
	request: NoticeRequest,
	/** `filedBy`: the filer's name, or their CID when nobody here has it. */
	record: CtrsRecordNotice & { filedBy: string }
): Notice {
	return ctrsNotice(
		request,
		record,
		`${recordLine(request, record)}, filed by ${record.filedBy}, who isn't their teacher on the card (${teacherOnCard(request)}). The card was not moved. Ask the teacher to mark the training complete on /teach, or move the card by hand.`
	);
}

/**
 * A Recommend for a gradesheet student, whoever filed it (decisions/0049):
 * their course ends only once every lesson plan is passed, and only their
 * teacher ends it here. `stillToPass` is the plans' codes; empty once every one
 * is passed.
 */
export function ctrsGradesheetRecommendNotice(
	request: NoticeRequest,
	/** `filedBy`: the filer's name, their CID when nobody here has it, or null when VATUSA names nobody. */
	record: CtrsRecordNotice & { filedBy: string | null; stillToPass: readonly string[] }
): Notice {
	const filed = record.filedBy ? `, filed by ${record.filedBy}` : '';
	const standing =
		record.stillToPass.length > 0
			? `${request.name} still has gradesheets to pass: ${record.stillToPass.join(', ')}.`
			: `${request.name} has passed every lesson plan: their teacher can mark training complete on /teach.`;
	return ctrsNotice(
		request,
		record,
		`${recordLine(request, record)}${filed}. ${standing} The card was not moved.`
	);
}

/**
 * A record that names no instructor, so it can't be checked against the
 * card's teacher: the examiner must not be them, and a Recommend must be theirs.
 */
export function ctrsNoInstructorNotice(request: NoticeRequest, record: CtrsRecordNotice): Notice {
	return ctrsNotice(
		request,
		record,
		`${recordLine(request, record)}, but VATUSA names no instructor on it, so it can't be checked against their teacher on the card (${teacherOnCard(request)}). The card was not moved. ${CHECK_BY_HAND}`
	);
}

/**
 * A record that would end a Custom Training card, for a student with another
 * card open: it could be for either, so neither is moved.
 */
export function ctrsUnclearCourseNotice(request: NoticeRequest, record: CtrsRecordNotice): Notice {
	return ctrsNotice(
		request,
		record,
		`${student(request)} has a CTRS record of ${formatCardDate(record.day, 'long')} ${RECORD_SAYS[record.says]} at ${record.position}, but more than one of their courses could be the one it's for. The card was not moved.`
	);
}

function teacherOnCard(request: NoticeRequest): string {
	return request.teacher?.trim() || 'no teacher';
}

/**
 * A request has failed to reach the TRK board too many times, and the cron has
 * stopped trying. Nobody on the training staff can see it until it is fixed.
 */
export function stuckRequestNotice(
	request: Pick<NoticeRequest, 'name' | 'cid' | 'course'>,
	error: string,
	attempts: number
): Notice {
	return {
		audience: 'tech-team',
		tone: 'warning',
		title: `Training enrollment not on the board: ${request.name}`,
		summary: `Filing it failed ${attempts} times, so it is no longer retried. Fix the cause, then retry it from Health.`,
		link: `${SITE_URL}/admin`,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Course', value: course(request.course) },
			{ label: 'Last error', value: error }
		]
	};
}

/**
 * Someone has enrolled through the form. Sent as they submit, whether or not
 * the card has reached the TRK board yet: a card that has not is filed by the
 * cron, and the training admins hear separately if that keeps failing.
 *
 * Not sent for a card staff file by hand on the board — they already know.
 */
export function newEnrollmentNotice(
	request: NoticeRequest & {
		rating: string | null;
		availability: string | null;
		notificationPreference: string | null;
		/** Who enrolled them, when staff did it for them. */
		enrolledBy?: string | null;
	}
): Notice {
	const contact = request.notificationPreference
		? (NOTIFICATION_LABELS[request.notificationPreference as keyof typeof NOTIFICATION_LABELS] ??
			request.notificationPreference)
		: null;

	return {
		audience: 'training-admins',
		title: `New enrollment: ${request.name}`,
		summary: request.enrolledBy
			? `${request.enrolledBy} enrolled ${request.name} in ${course(request.course)}, and they are on the waitlist.`
			: `${request.name} has enrolled in ${course(request.course)} and is on the waitlist.`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			...(request.enrolledBy ? [{ label: 'Enrolled by', value: request.enrolledBy }] : []),
			{ label: 'Course', value: course(request.course) },
			...(request.rating ? [{ label: 'Rating', value: request.rating }] : []),
			...(contact ? [{ label: 'Contact by', value: contact }] : []),
			...(request.availability ? [{ label: 'Availability', value: request.availability }] : []),
			...(request.issueKey
				? card(request)
				: [{ label: 'TRK card', value: 'Not on the board yet. It is filed automatically.' }])
		]
	};
}

/** Where a student takes the course. */
const ACADEMY_URL = 'https://academy.vatusa.net';

/** "October 31, 2026", or a plain phrase when the card's date cannot be read. */
function deadline(assignedOn: string): string {
	const date = academyDeadline(assignedOn);
	return date ? formatCardDate(date, 'long') : `${ACADEMY_COURSE_DAYS} days after it was assigned`;
}

/**
 * What a student is told about their VATUSA Academy course, privately: when it
 * is assigned, as the 30 days run down, and when they are up.
 */
export function vatusaReminderMessage(
	reminder: AcademyReminder,
	request: { course: string; assignedOn: string }
): DirectNotice {
	const forCourse = course(request.course);
	const by = deadline(request.assignedOn);

	switch (reminder) {
		case 'assigned':
			return {
				title: 'Your VATUSA Academy course has been assigned',
				summary: `Your VATUSA Academy course for ${forCourse} is ready. You have ${ACADEMY_COURSE_DAYS} days to complete it: by ${by}.`,
				link: ACADEMY_URL
			};
		case '22-days-left':
		case '16-days-left': {
			const days = reminder === '22-days-left' ? 22 : 16;
			return {
				title: `${days} days left on your VATUSA Academy course`,
				summary: `Your VATUSA Academy course for ${forCourse} needs to be completed by ${by}.`,
				link: ACADEMY_URL
			};
		}
		case 'expired':
			return {
				tone: 'warning',
				title: 'Your VATUSA Academy course is overdue',
				summary: `The ${ACADEMY_COURSE_DAYS} days to complete your VATUSA Academy course for ${forCourse} ended on ${by}. Please contact the training staff.`,
				link: ACADEMY_URL
			};
	}
}

/** The time is up and the course is not passed: the training admins decide what happens. */
export function vatusaOverdueNotice(request: NoticeRequest & { assignedOn: string }): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `VATUSA course overdue: ${request.name}`,
		summary: `${request.name} has not passed the VATUSA Academy course for ${course(request.course)} within ${ACADEMY_COURSE_DAYS} days.`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Assigned', value: formatCardDate(request.assignedOn, 'long') },
			{ label: 'Due', value: deadline(request.assignedOn) },
			...card(request)
		]
	};
}

/** A reminder that could not go to the student, because they have no Discord account linked. */
export function vatusaUndeliveredNotice(
	reminder: AcademyReminder,
	request: NoticeRequest & { assignedOn: string }
): Notice {
	const message = vatusaReminderMessage(reminder, request);
	return {
		audience: 'training-admins',
		title: `Could not message ${request.name} about their VATUSA course`,
		summary: `${request.name} has no Discord account linked, so this was not sent. Please pass it on another way.`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Message', value: `${message.title}. ${message.summary}` },
			...card(request)
		]
	};
}

/*
 * Roster removal: a request taken off because its student left the home
 * roster. Dates arrive as facility days (`YYYY-MM-DD`, from `toFacilityDate()`).
 * See `$lib/server/enrollments/roster-removals.ts`.
 */

/**
 * A request was removed because its student left the home roster. `was` is the
 * status it left; `untold` names everyone the removal should have reached
 * privately and could not.
 */
export function rosterRemovalNotice(
	request: NoticeRequest & {
		was: string;
		leftHomeOn: string;
		restoreBy: string;
		untold: string[];
	}
): Notice {
	return {
		audience: 'training-admins',
		title: `Left the home roster: ${request.name}`,
		summary: `${request.name} has been off the ZID home roster for more than 24 hours, so their ${course(request.course)} request was removed automatically. It is restored if they are back on the home roster by ${formatCardDate(request.restoreBy, 'long')}.`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Was', value: STATUS_LABELS[request.was] ?? request.was },
			...(request.teacher ? [{ label: 'Teacher', value: request.teacher }] : []),
			...(request.examiner ? [{ label: 'Examiner', value: request.examiner }] : []),
			{ label: 'Left the home roster', value: formatCardDate(request.leftHomeOn, 'long') },
			...(request.untold.length > 0
				? [{ label: 'Not told', value: request.untold.join(', ') }]
				: []),
			...card(request)
		]
	};
}

/** What the student is told, privately, when their request is removed. */
export function rosterRemovalStudentMessage(request: {
	course: string;
	restoreBy: string;
}): DirectNotice {
	return {
		title: 'Your training request is paused',
		summary: `You've left the ZID home roster, so your ${course(request.course)} request has been taken off the training queue. If you are back on the home roster by ${formatCardDate(request.restoreBy, 'long')}, it is restored to where it was.`,
		link: SITE_URL
	};
}

/** What the teacher of a student in training is told, privately. */
export function rosterRemovalTeacherMessage(request: {
	name: string;
	course: string;
	restoreBy: string;
}): DirectNotice {
	return {
		title: `${request.name} has left the home roster`,
		summary: `${request.name} has left the ZID home roster, so their ${course(request.course)} training is paused and no longer takes one of your slots. If they are back by ${formatCardDate(request.restoreBy, 'long')}, their request is restored to where it was.`
	};
}

/** What the examiner who had claimed the rating exam is told, privately. */
export function rosterRemovalExaminerMessage(request: {
	name: string;
	course: string;
	restoreBy: string;
}): DirectNotice {
	return {
		title: `${request.name}'s rating exam is paused`,
		summary: `${request.name} has left the ZID home roster, so the ${course(request.course)} rating exam you claimed is paused. If they are back by ${formatCardDate(request.restoreBy, 'long')}, their request is restored to where it was.`
	};
}

/**
 * A pass's removals of students who left more than 30 days ago (on the first
 * run, or after Stop keeping in line): removed and closed in the same pass,
 * with nobody messaged. One notice for all of
 * them, a line each, in the description rather than as fields so that more
 * than Discord's 25 fields still fit.
 */
export function rosterRemovalSummaryNotice(
	requests: (NoticeRequest & { was: string; leftHomeOn: string })[]
): Notice {
	const lines = requests.map((request) => {
		const where = card(request)[0]?.value;
		return `${student(request)}: ${course(request.course)}, ${STATUS_LABELS[request.was] ?? request.was}, left ${formatCardDate(request.leftHomeOn, 'long')}${where ? ` (${where})` : ''}`;
	});

	return {
		audience: 'training-admins',
		title: `Closed ${requests.length} ${requests.length === 1 ? 'request' : 'requests'} from students who left the home roster`,
		summary: [
			'These students left the ZID home roster more than 30 days ago, so their requests were removed and closed for good. Nobody was messaged. Each can enroll again, at the back of the line.',
			'',
			...lines
		].join('\n')
	};
}

/**
 * A request's restore window ran out without the student returning, so it is
 * closed for good. One line for the training admins; the student is not told.
 * `restoreBy` is a facility day (`2026-11-19`).
 *
 * With `closedBy`, an admin pressed Close for good on `/waitlist` before the
 * window ran out: the same line, saying who.
 */
export function rosterExpiryNotice(request: {
	name: string;
	cid: string;
	course: string;
	restoreBy: string;
	closedBy?: string;
}): Notice {
	const closedBy = request.closedBy ? `, closed by ${request.closedBy}` : '';
	return {
		audience: 'training-admins',
		title: `Request closed: ${request.name}`,
		summary: `${student(request)} did not return to the ZID home roster by ${formatCardDate(request.restoreBy, 'long')}; their ${course(request.course)} request is closed for good${closedBy}.`
	};
}

/*
 * Restore: a request a roster removal took off, put back where it was. `stage`
 * is TRK's name for where it went back to (`Waitlist`, `In Training`, …), as
 * the card's comment says it.
 */

/**
 * A request was restored, by this app or on the board. `keptInLine` when its
 * student is still away (restored on the board); `teacherCleared` holds the
 * initials taken off an In Training card whose teacher is no longer active.
 */
export function rosterRestoreNotice(
	request: NoticeRequest & {
		stage: string;
		keptInLine: boolean;
		teacherCleared: string | null;
		untold: string[];
	}
): Notice {
	const keptInLine = request.keptInLine
		? ' They are still off the ZID home roster, so it is kept in line and is not removed again while they are away.'
		: '';
	const teacher = request.teacherCleared
		? `${request.teacherCleared} cleared: no longer an active teacher`
		: request.teacher;

	return {
		audience: 'training-admins',
		title: `Restored: ${request.name}`,
		summary: `${request.name}'s ${course(request.course)} request was restored to ${request.stage}, at its old place in line.${keptInLine}`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Restored to', value: request.stage },
			...(teacher ? [{ label: 'Teacher', value: teacher }] : []),
			...(request.examiner ? [{ label: 'Examiner', value: request.examiner }] : []),
			...(request.untold.length > 0
				? [{ label: 'Not told', value: request.untold.join(', ') }]
				: []),
			...card(request)
		]
	};
}

/** What the student is told, privately, when their request is restored. */
export function rosterRestoreStudentMessage(request: {
	course: string;
	stage: string;
	teacherCleared: boolean;
}): DirectNotice {
	const teacher = request.teacherCleared
		? ' Your teacher is not taking students right now, so you wait on the waitlist for a new one.'
		: '';
	return {
		title: 'Your training request is back',
		summary: `Your ${course(request.course)} request has been restored to ${request.stage}, at its old place in line.${teacher}`,
		link: SITE_URL
	};
}

/** What the teacher a request was restored to is told, privately. */
export function rosterRestoreTeacherMessage(request: {
	name: string;
	cid: string;
	course: string;
	issueKey: string | null;
}): DirectNotice {
	const linked = teacherLinkedName(request.name, request.cid, request.issueKey);
	return {
		title: `${request.name} is back in training with you`,
		summary: `${linked}'s ${course(request.course)} training has been restored, so they are your student again and take one of your slots.`
	};
}

/** What the examiner still named on a restored card is told, privately. */
export function rosterRestoreExaminerMessage(request: {
	name: string;
	cid: string;
	course: string;
	issueKey: string | null;
	stage: string;
}): DirectNotice {
	const linked = teacherLinkedName(request.name, request.cid, request.issueKey);
	return {
		title: `${request.name}'s request is back`,
		summary: `${linked}'s ${course(request.course)} request has been restored to ${request.stage}, and you are still named on it as examiner.`
	};
}

/**
 * The board import found a hand-filed card for a request the roster removals
 * job took off before it was filed, after its window closed, and left the card
 * unlinked. Sent once per card.
 */
export function importLeftUnlinkedNotice(request: NoticeRequest & { issueKey: string }): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Card left unlinked: ${request.issueKey}`,
		summary: `${request.issueKey} matches ${request.name}'s ${course(request.course)} request, which closed after they left the ZID home roster, so the import left it unlinked. Enroll them again, or close the card.`,
		link: request.issueUrl ?? undefined,
		fields: [{ label: 'Student', value: student(request) }, ...card(request)]
	};
}

/**
 * Jira refused to take a returning student's card off Removed. Sent once per
 * request, however many passes retry it. `transition` is the one the board
 * needs; `error` is what Jira said.
 */
export function rosterRestoreRefusedNotice(
	request: NoticeRequest & { stage: string; transition: string; error: string }
): Notice {
	return {
		audience: 'training-admins',
		tone: 'warning',
		title: `Restore waiting on the board: ${request.name}`,
		summary: `${request.name} is back on the ZID home roster, but TRK refused to move their ${course(request.course)} request from Removed to ${request.stage}, so it has not been restored. It is tried again on every pass, and this is the only notice. Has the "${request.transition}" transition been added to the board?`,
		link: request.issueUrl ?? undefined,
		fields: [
			{ label: 'Student', value: student(request) },
			{ label: 'Restore to', value: request.stage },
			{ label: 'Jira said', value: request.error },
			...card(request)
		]
	};
}
