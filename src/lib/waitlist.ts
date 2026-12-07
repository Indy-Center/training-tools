import type { StaffOffers } from './staff-actions';
import type { SlotSummary } from './teachers';
import type { TeacherGate } from './vatusa-academy';

/**
 * The staff sheet's rows, as `/waitlist` draws them: every request staff are
 * still working, not only the ones waiting. Here rather than under
 * `$lib/server/` because a component uses the types; the rows themselves are
 * built in `$lib/server/enrollments/waitlist.ts`.
 */

/** A teacher someone on the waitlist could be given. */
export type TeacherChoice = {
	cid: string;
	label: string;
	/** Their students in training against their slots, to colour and label them. */
	slots: SlotSummary;
};

/**
 * The statuses the sheet lists, in the order a request moves through them.
 * Left out: Audit, which has its own page (`/admin/audit`), and anything
 * closed — completed, removed or withdrawn.
 */
export const SHEET_STATUSES = ['waitlist', 'in-training', 'rating-exam', 'needs-catp'] as const;
export type SheetStatus = (typeof SHEET_STATUSES)[number];

export type WaitlistRow = {
	id: string;
	status: SheetStatus;
	cid: string;
	name: string;
	ratingShort: string | null;
	course: string;
	courseName: string;
	/** 1 is next, within their course. Null once they are off the waitlist. */
	position: number | null;
	/** Their teacher, and at the rating exam their examiner, by name. Null until assigned. */
	teacher: string | null;
	/** Their teacher's CID, when the board's value is one of ours. For preselecting them. */
	teacherCid: string | null;
	examiner: string | null;
	waitlistedAt: Date;
	availability: string | null;
	notificationPreference: string | null;
	/**
	 * Their address, only for someone who asked to be reached by email and only
	 * when we hold one. The sheet is loaded for `training:students:manage` alone.
	 */
	contactEmail: string | null;
	/**
	 * Their Discord user id, only for someone who asked to be reached on Discord
	 * and only when VATUSA has one linked, for a link to their Discord profile.
	 */
	contactDiscordId: string | null;
	/** The written exam this course needs, or null when it needs none. */
	exam: string | null;
	vatusaAssignedOn: string | null;
	vatusaCompletedOn: string | null;
	/** A placing is held (it credited plans), which Change course clears. */
	placed: boolean;
	/** An edition of the course is kept, which Change course clears. */
	editionKept: boolean;
	gate: TeacherGate;
	issueKey: string | null;
	/** Active teachers who may teach this course: to assign one, or to change to. */
	teachers: TeacherChoice[];
	/**
	 * Their student is off the home roster and the request is not yet removed
	 * nor kept in line: staff may keep it in line, so a roster removal skips it.
	 */
	mayKeepInLine: boolean;
	/** Who keeps it in line, by name, or "the board"; null when it is not kept. */
	keptInLineBy: string | null;
	/** Staff's actions its stage allows (`staffOffers()`); none at Audit. */
	offers: StaffOffers;
	/**
	 * A gradesheet student in training: the lesson they are on, shown in place
	 * of the status, and whether it is a repeat. Null shows the status.
	 */
	lesson: { code: string; repeat: boolean } | null;
	/** Change next lesson's choices: the kept edition's lesson plans that are not exams. */
	choices: { id: string; code: string; title: string }[];
	/**
	 * Place at a lesson plan's choices and the request's revision, where it is
	 * offered (`staffPlacing()`); null where it isn't, and where it isn't read.
	 */
	place: {
		choices: { id: string; code: string; title: string }[];
		revision: number;
		placedCode: string | null;
	} | null;
};

/**
 * A request in its restore window, for the sheet's **Left the roster** group.
 * Dates are facility days (`2026-11-19`), as the card's comment gives them.
 * See decisions/0037-roster-removal-and-restore.md
 */
export type LeftRosterRow = {
	id: string;
	cid: string;
	name: string;
	course: string;
	courseName: string;
	/** The stage the removal took it from, and a restore puts it back to. */
	from: SheetStatus;
	/** The card's teacher, by name. */
	teacher: string | null;
	leftHomeOn: string;
	restoreBy: string;
	issueKey: string | null;
};

/**
 * A teacher's slots as a dropdown shows them: "(2 open)", "(full)", "(1 over)",
 * "(slots not set)". Says in words what the option's colour says, for pickers
 * that ignore it.
 */
export function slotsLabel(slots: SlotSummary): string {
	if (slots.total === null) return '(slots not set)';
	if (slots.used > slots.total) return `(${slots.used - slots.total} over)`;
	return slots.available === 0 ? '(full)' : `(${slots.available} open)`;
}

/** One course's rows on the sheet. */
export type CourseGroup<Row extends { course: string }> = {
	code: string;
	rows: Row[];
};

/**
 * Rows gathered by course, keeping the order they came in — both of the
 * courses and of the rows inside each. The server has already sorted them.
 */
export function groupByCourse<Row extends { course: string }>(
	rows: readonly Row[]
): CourseGroup<Row>[] {
	const groups = new Map<string, Row[]>();
	for (const row of rows) {
		const group = groups.get(row.course);
		if (group) group.push(row);
		else groups.set(row.course, [row]);
	}
	return [...groups].map(([code, members]) => ({ code, rows: members }));
}

/** Which statuses the sheet is showing. */
export type StatusFilter = Record<SheetStatus, boolean>;

/** Every status on, which is how the sheet opens. */
export function allStatuses(): StatusFilter {
	return Object.fromEntries(SHEET_STATUSES.map((status) => [status, true])) as StatusFilter;
}

/** The rows a set of filters leaves: statuses that are on, and one course or all of them. */
export function filterRows<Row extends { course: string; status: SheetStatus }>(
	rows: readonly Row[],
	filter: { statuses: StatusFilter; course: string }
): Row[] {
	return rows.filter(
		(row) => filter.statuses[row.status] && (!filter.course || row.course === filter.course)
	);
}

/** How many rows are at each status, whatever the filters say. */
export function countByStatus(
	rows: readonly { status: SheetStatus }[]
): Record<SheetStatus, number> {
	return Object.fromEntries(
		SHEET_STATUSES.map((status) => [status, rows.filter((row) => row.status === status).length])
	) as Record<SheetStatus, number>;
}
