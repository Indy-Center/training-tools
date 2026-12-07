/**
 * The events `activity_log` records, and how a timeline words them.
 *
 * Not under `$lib/server/` on purpose — the timeline component renders these.
 *
 * Only events with no other home are logged. Certification grants and
 * revocations live in `certifications`, and qualification changes in
 * `teacher_qualifications`; the timeline reads those tables directly rather
 * than keeping a second copy here. See `$lib/server/timeline.ts`.
 *
 * **Temporary home.** All of this is meant to move to a central log on
 * identity, shared by every app. Keep events small, CID-keyed and
 * self-describing so that move is a copy, not a redesign.
 */
export const ACTIVITY_EVENTS = [
	// Every controller, written by the roster sync.
	'roster.joined',
	'roster.left',
	'roster.returned',
	// Teachers, written by the teacher roster sync.
	'teacher.joined',
	'teacher.left',
	'teacher.returned',
	'teacher.role-added',
	'teacher.role-removed',
	// Teachers, written by a manager or by the teacher.
	'teacher.status',
	'teacher.initials',
	'teacher.availability',
	'teacher.message',
	'teacher.slots',
	// A course's gradesheets switch, written under the training admin who
	// changed it: `note` is the course. No controller's timeline shows it.
	'course.gradesheets',
	// A training request's actions, written on the student's CID under the
	// actor who took them. The student's own page never shows them.
	'exam.claimed',
	'exam.released',
	'exam.examiner-allowed',
	'request.placed',
	'lesson.discarded',
	// When the student can train, changed by them or for them: `note` is the
	// course, never the text.
	'request.availability'
] as const;
export type ActivityEvent = (typeof ACTIVITY_EVENTS)[number];

/**
 * What changed. `from`/`to` for edits, `role` for role changes, `note` for
 * anything a person should read.
 */
export type ActivityDetail = {
	from?: string | number | null;
	to?: string | number | null;
	role?: string;
	note?: string;
	/** Why, for a row whose reason only training admins read (a placing's). */
	reason?: string;
};

/** The events a request's actions write: `exam.*` are also the examiner's own history. */
export const REQUEST_EVENTS: readonly ActivityEvent[] = [
	'exam.claimed',
	'exam.released',
	'exam.examiner-allowed',
	'request.placed',
	'lesson.discarded',
	'request.availability'
];

/** The exam events shown on the actor's `/teachers/[cid]` as well as the student's page. */
export const EXAMINER_EVENTS: readonly ActivityEvent[] = ['exam.claimed', 'exam.released'];

export const ACTIVITY_LABELS: Record<ActivityEvent, string> = {
	'roster.joined': 'Joined the ZID roster',
	'roster.left': 'Left the ZID roster',
	'roster.returned': 'Returned to the ZID roster',
	'teacher.joined': 'Joined the teacher roster',
	'teacher.left': 'Left the teacher roster',
	'teacher.returned': 'Returned to the teacher roster',
	'teacher.role-added': 'Gained a teaching role',
	'teacher.role-removed': 'Lost a teaching role',
	'teacher.status': 'Teacher status changed',
	'teacher.initials': 'Initials changed',
	'teacher.availability': 'Availability changed',
	'teacher.message': 'Message to students changed',
	'teacher.slots': 'Student slots changed',
	'course.gradesheets': 'Gradesheets switch changed',
	'exam.claimed': 'Exam claimed',
	'exam.released': 'Exam released',
	'exam.examiner-allowed': 'Examiner allowed',
	'request.placed': 'Placed at a lesson plan',
	'lesson.discarded': 'Lesson discarded',
	'request.availability': 'Training availability changed'
};
